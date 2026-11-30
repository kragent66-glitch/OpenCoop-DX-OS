// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"
)

const (
	maxHarvestKg    = 10000000
	maxSizePerKg    = 1000
	harvestsShown   = 100
	auditOpHarvest  = "HARVEST_RECORDED"
	lotSubjectLabel = "lot:"
)

// LotCode is <HTX>-<YYYYMMDD>-<n>, n counting the lots of that cooperative on that harvest date from 1.
func LotCode(htx string, harvestedOn time.Time, n int) string {
	return fmt.Sprintf("%s-%s-%d", htx, harvestedOn.Format("20060102"), n)
}

// auditFailure marks the error of the audit call, so the page can tell it from a database error.
type auditFailure struct{ err error }

func (e *auditFailure) Error() string { return "the audit event could not be written" }
func (e *auditFailure) Unwrap() error { return e.err }

// recordHarvest saves the lot and writes HARVEST_RECORDED into the core's audit chain as one step: the lot is committed
// only after the audit call succeeded, so a lot never exists without its event. An audit failure comes back as *auditFailure.
func recordHarvest(ctx context.Context, store Store, core Core, who Caller, htx string, h Harvest) (Harvest, error) {
	return store.CreateHarvest(ctx, htx, h, func(saved Harvest) error {
		details := map[string]any{ // no person: the chain is shown on a public page
			"pond_code":    saved.PondCode,
			"harvested_on": saved.HarvestedOn.Format(dateLayout),
			"weight_kg":    saved.WeightKg,
			"size_per_kg":  saved.SizePerKg,
		}
		if err := core.RecordAudit(ctx, who, auditOpHarvest, lotSubjectLabel+saved.LotCode, details); err != nil {
			return &auditFailure{err}
		}
		return nil
	})
}

// HarvestsPage is the data of the harvests page.
type HarvestsPage struct {
	Ponds    []Pond
	Harvests []Harvest
	Htx      string
	Today    string
}

func (s *Server) harvestsPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg, notice string) {
	ctx := r.Context()
	ponds, err := s.store.ListPonds(ctx, c.Htx)
	if err != nil {
		s.serverError(w, "list ponds", err)
		return
	}
	lots, err := s.store.ListHarvests(ctx, c.Htx, harvestsShown)
	if err != nil {
		s.serverError(w, "list harvests", err)
		return
	}
	s.render(w, r, status, "harvests", "Thu hoạch", errMsg, notice, HarvestsPage{
		Ponds: activePonds(ponds), Harvests: lots, Htx: c.Htx, Today: vietnamDay(s.cfg.Now()).Format(dateLayout)})
}

func (s *Server) listHarvests(w http.ResponseWriter, r *http.Request, c Claims) {
	s.harvestsPage(w, r, c, http.StatusOK, "", "")
}

func (s *Server) addHarvest(w http.ResponseWriter, r *http.Request, c Claims) {
	ctx := r.Context()
	pondCode := r.Form.Get("pond_code")
	harvestedOn, dateErr := time.Parse(dateLayout, r.Form.Get("harvested_on"))
	weight, weightErr := strconv.ParseFloat(strings.TrimSpace(r.Form.Get("weight_kg")), 64)
	size, sizeErr := strconv.Atoi(strings.TrimSpace(r.Form.Get("size_per_kg")))
	problem := ""
	switch {
	case dateErr != nil || harvestedOn.After(vietnamDay(s.cfg.Now())):
		problem = "Ngày thu hoạch phải là một ngày có thật, không sau hôm nay."
	case weightErr != nil || math.IsNaN(weight) || weight <= 0 || weight > maxHarvestKg:
		problem = "Khối lượng là số lớn hơn 0 và không quá 10000000 kg."
	case sizeErr != nil || size < 1 || size > maxSizePerKg:
		problem = "Cỡ tôm là số nguyên từ 1 đến 1000 con mỗi kg."
	}
	if problem == "" && !ValidPondCode(pondCode) {
		problem = "Chọn một ao đang nuôi của HTX."
	}
	if problem == "" {
		pond, found, err := s.store.GetPond(ctx, c.Htx, pondCode)
		if err != nil {
			s.serverError(w, "get pond", err)
			return
		}
		if !found || !pond.Active {
			problem = "Chọn một ao đang nuôi của HTX."
		}
		// Triple Red-Lock, the point of closing a lot: while today is inside the drug withdrawal, the shrimp may not be sold.
		if today := vietnamDay(s.cfg.Now()); problem == "" && pond.WithdrawalUntil != nil && !today.After(*pond.WithdrawalUntil) {
			s.harvestsPage(w, r, c, http.StatusConflict, "Khoá đỏ: ao "+pond.Code+" còn trong thời gian ngưng thuốc tới hết ngày "+
				pond.WithdrawalUntil.Format("02/01/2006")+". Chưa được đóng lô bán.", "")
			return
		}
	}
	if problem != "" {
		s.harvestsPage(w, r, c, http.StatusUnprocessableEntity, problem, "")
		return
	}
	_, err := recordHarvest(ctx, s.store, s.core, userCaller(r), c.Htx,
		Harvest{PondCode: pondCode, HarvestedOn: harvestedOn, WeightKg: weight, SizePerKg: size})
	var failure *auditFailure
	if errors.As(err, &failure) {
		s.logf("harvest not saved, the audit event failed: %v", failure.err)
		s.harvestsPage(w, r, c, http.StatusBadGateway, "Chưa ghi được vào chuỗi kiểm toán nên chưa lưu lô nào. Hãy thử lại sau.", "")
		return
	}
	if err != nil {
		s.serverError(w, "create harvest", err)
		return
	}
	s.redirect(w, r, "/harvests") // back to the list, where the new lot has its public link; a refresh does not post again
}
