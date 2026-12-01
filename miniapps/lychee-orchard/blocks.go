// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"net/http"
	"strconv"
	"strings"
)

func hasuraRole(c Claims) string {
	for _, role := range []string{"manager", "officer", "farmer"} {
		if c.Has(role) {
			return role
		}
	}
	return ""
}

func isOffice(c Claims) bool { return c.Has("manager") || c.Has("officer") }

// canWrite: the office writes on every block of the cooperative; a farmer only on a block whose household account is theirs.
// The store checks the same rule again under the block lock; this one only decides what the forms offer.
func canWrite(c Claims, b Block) bool {
	return isOffice(c) || (c.Has("farmer") && b.HouseholdUserID != "" && b.HouseholdUserID == c.Sub)
}

// households reads the households the caller may see; a core that does not answer is logged and gives none.
func (s *Server) households(r *http.Request, c Claims) ([]Household, bool) {
	list, err := s.core.Households(r.Context(), r.Header.Get("Authorization"), hasuraRole(c))
	if err != nil {
		s.logf("households: %v", err)
		return nil, false
	}
	return list, true
}

func findHousehold(list []Household, id string) (Household, bool) {
	for _, h := range list {
		if h.ID == id {
			return h, true
		}
	}
	return Household{}, false
}

// BlockRow is one line of the block list.
type BlockRow struct {
	Block     Block
	Household string // the household's name, "" when none is set or the core did not answer
	ClearFrom string // the earliest day the block may be harvested, dd/mm/yyyy; "" when it was never sprayed
	InPeriod  bool   // still inside the PHI period today
}

// BlocksPage is the data of the block list.
type BlocksPage struct {
	Rows            []BlockRow
	CanEdit         bool
	Households      []Household
	HouseholdsKnown bool // false when the core did not answer: the household can then not be changed
}

func (s *Server) blocksPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
	ctx := r.Context()
	blocks, err := s.store.Blocks(ctx, c.Htx)
	if err != nil {
		s.serverError(w, "list blocks", err)
		return
	}
	households, known := s.households(r, c)
	page := BlocksPage{CanEdit: isOffice(c), Households: households, HouseholdsKnown: known}
	today := s.today()
	for _, b := range blocks {
		row := BlockRow{Block: b}
		if h, ok := findHousehold(households, b.HouseholdID); ok {
			row.Household = h.Name
		}
		verdict, err := s.store.PhiClear(ctx, c.Htx, b.Code, today)
		if err != nil {
			s.serverError(w, "phi clear", err)
			return
		}
		if verdict.Until != "" {
			row.ClearFrom, row.InPeriod = viDay(verdict.Until), !verdict.OK && b.Active
		}
		page.Rows = append(page.Rows, row)
	}
	s.render(w, r, status, "blocks", "Khối vườn", errMsg, "", page)
}

func (s *Server) listBlocks(w http.ResponseWriter, r *http.Request, c Claims) {
	s.blocksPage(w, r, c, http.StatusOK, "")
}

// saveBlock adds a block or changes one (the code names it). The household is kept when the form leaves it out or the core
// does not answer, and a new household must be one the caller can read in the core.
func (s *Server) saveBlock(w http.ResponseWriter, r *http.Request, c Claims) {
	ctx := r.Context()
	block := Block{Code: r.Form.Get("code"), Name: trimmed(r.Form.Get("name")), Variety: trimmed(r.Form.Get("variety")),
		PUC: trimmed(r.Form.Get("puc_code")), GlobalGAP: trimmed(r.Form.Get("globalgap_cert_no"))}
	var areaErr, treeErr error
	block.AreaM2, areaErr = strconv.Atoi(trimmed(r.Form.Get("area_m2")))
	block.TreeCount, treeErr = strconv.Atoi(trimmed(r.Form.Get("tree_count")))
	if areaErr != nil || treeErr != nil {
		s.blocksPage(w, r, c, http.StatusUnprocessableEntity, "Diện tích và số cây là số nguyên, từ 0 trở lên.")
		return
	}
	if !blockCodePattern.MatchString(block.Code) {
		s.blocksPage(w, r, c, http.StatusUnprocessableEntity, "Mã khối gồm chữ, số, gạch ngang hoặc gạch dưới, tối đa 40 ký tự.")
		return
	}
	before, existed, err := s.store.Block(ctx, c.Htx, block.Code)
	if err != nil {
		s.serverError(w, "get block", err)
		return
	}
	if existed {
		block.HouseholdID, block.HouseholdUserID = before.HouseholdID, before.HouseholdUserID
	}
	if _, sent := r.Form["household_id"]; sent {
		block.HouseholdID = r.Form.Get("household_id")
		if block.HouseholdID == "" {
			block.HouseholdUserID = ""
		} else {
			// While the core answers, the account is copied at every save (the household may have got or changed its account); the old
			// value stays only when the core does not answer and the household is the same one.
			list, known := s.households(r, c)
			switch {
			case known:
				chosen, ok := findHousehold(list, block.HouseholdID)
				if !ok {
					s.blocksPage(w, r, c, http.StatusUnprocessableEntity, "Hộ không có trong danh sách nông hộ của HTX.")
					return
				}
				block.HouseholdUserID = chosen.KeycloakUserID // the account that may write on the block and hears its notices
			case existed && before.HouseholdID == block.HouseholdID:
				// keep the account copied before
			default:
				s.blocksPage(w, r, c, http.StatusBadGateway, "Chưa đọc được danh sách nông hộ từ lõi, nên chưa đổi được hộ. Thử lại sau.")
				return
			}
		}
	}
	if err := validateBlock(&block); err != nil { // before the audit: a refused block must leave no entry behind
		status, msg := failure(err)
		s.blocksPage(w, r, c, status, msg)
		return
	}
	// A change of household changes who may write on the block: it is audited first, so nothing changes when the core does not take it.
	if before.HouseholdID != block.HouseholdID {
		callCtx, cancel := context.WithTimeout(ctx, coreHookTimeout)
		err := s.core.RecordAudit(callCtx, auditCaller(c), auditBlockHousehold, "block:"+block.Code,
			map[string]any{"from_household_id": before.HouseholdID, "to_household_id": block.HouseholdID, "changed_by_sub": c.Sub})
		cancel()
		if err != nil {
			s.logf("audit household change: %v", err)
			s.blocksPage(w, r, c, http.StatusBadGateway, coreNotAcceptedText)
			return
		}
	}
	if err := s.store.SaveBlock(ctx, c.Htx, block); err != nil {
		if status, msg := failure(err); status != 0 {
			s.blocksPage(w, r, c, status, msg)
			return
		}
		s.serverError(w, "save block", err)
		return
	}
	s.redirect(w, r, "/blocks")
}

func (s *Server) deactivateBlock(w http.ResponseWriter, r *http.Request, c Claims) {
	code := r.PathValue("code")
	if !blockCodePattern.MatchString(code) || strings.ContainsAny(code, "\n") {
		http.NotFound(w, r)
		return
	}
	if err := s.store.DeactivateBlock(r.Context(), c.Htx, code); err != nil {
		s.serverError(w, "deactivate block", err)
		return
	}
	s.redirect(w, r, "/blocks")
}
