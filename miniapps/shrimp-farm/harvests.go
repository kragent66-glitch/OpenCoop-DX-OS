// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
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

// recordHarvest saves the lot, then writes HARVEST_RECORDED into the core's audit chain. The lot is kept when the
// audit call fails: the returned auditErr tells the caller, and the lot page then says the chain has no event for it.
func recordHarvest(ctx context.Context, store Store, core Core, who Caller, htx string, h Harvest) (saved Harvest, auditErr, err error) {
	saved, err = store.CreateHarvest(ctx, htx, h)
	if err != nil {
		return Harvest{}, nil, err
	}
	details := map[string]any{ // no person: the chain is shown on a public page
		"pond_code":    saved.PondCode,
		"harvested_on": saved.HarvestedOn.Format(dateLayout),
		"weight_kg":    saved.WeightKg,
		"size_per_kg":  saved.SizePerKg,
	}
	auditErr = core.RecordAudit(ctx, who, auditOpHarvest, lotSubjectLabel+saved.LotCode, details)
	return saved, auditErr, nil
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
	}
	if problem != "" {
		s.harvestsPage(w, r, c, http.StatusUnprocessableEntity, problem, "")
		return
	}
	lot, auditErr, err := recordHarvest(ctx, s.store, s.core, userCaller(r), c.Htx,
		Harvest{PondCode: pondCode, HarvestedOn: harvestedOn, WeightKg: weight, SizePerKg: size})
	if err != nil {
		s.serverError(w, "create harvest", err)
		return
	}
	if auditErr != nil {
		s.logf("harvest %s saved but the audit event failed: %v", lot.LotCode, auditErr)
		s.harvestsPage(w, r, c, http.StatusOK, "", "Đã tạo lô "+lot.LotCode+" nhưng chưa ghi được vào chuỗi kiểm toán.")
		return
	}
	s.redirect(w, r, "/harvests")
}
