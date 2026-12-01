// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"errors"
	"math"
	"net/http"
	"strconv"
	"strings"
)

const (
	maxCycleDays    = 180 // from bloom to the expected harvest; a dragon fruit takes about 30 to 45 days
	maxEstimatedKg  = 10000000
	maxLightNights  = 120
	maxKWh          = 10000000
	maxCostVND      = 100000000000
	maxFutureBloomD = 60 // a cycle can be opened for a bloom planned up to 60 days ahead
)

// nextStatus is the only move of a cycle: open, then harvesting, then closed. A closed cycle stays closed.
var nextStatus = map[string]string{"OPEN": "HARVESTING", "HARVESTING": "CLOSED"}

// addCycle opens a flowering cycle. Several can be open on one orchard at the same time.
func (s *Server) addCycle(w http.ResponseWriter, r *http.Request, c Claims) {
	orchard, ok := s.findOrchard(w, r, c)
	if !ok {
		return
	}
	cycle := Cycle{OrchardID: orchard.ID, CycleCode: strings.TrimSpace(r.Form.Get("cycle_code")), Kind: r.Form.Get("kind"), Status: "OPEN"}
	bloom, bloomOK := parseDay(r.Form.Get("bloom_on"))
	harvest, harvestOK := parseDay(r.Form.Get("expected_harvest_on"))
	estimated, estErr := strconv.ParseFloat(strings.TrimSpace(r.Form.Get("estimated_kg")), 64)
	problem := ""
	switch {
	case !orchard.Active:
		problem = "Vườn đã ngừng, không mở đợt hoa mới."
	case !ValidCode(cycle.CycleCode):
		problem = `Mã đợt gồm chữ, số, "-" hoặc "_", tối đa 40 ký tự.`
	case cycleKindLabels[cycle.Kind] == "":
		problem = "Chọn loại đợt: tự nhiên hoặc chong đèn."
	case !bloomOK || bloom.After(s.today().AddDate(0, 0, maxFutureBloomD)):
		problem = "Ngày ra hoa là ngày có thật, không quá 60 ngày sau hôm nay."
	case !harvestOK || harvest.Before(bloom) || harvest.After(bloom.AddDate(0, 0, maxCycleDays)):
		problem = "Ngày dự kiến thu không trước ngày ra hoa và không quá 180 ngày sau đó."
	case estErr != nil || math.IsNaN(estimated) || estimated < 0 || estimated > maxEstimatedKg:
		problem = "Sản lượng ước tính là số kg từ 0 trở lên."
	}
	if problem != "" {
		s.orchardPage(w, r, c, orchard, http.StatusUnprocessableEntity, problem, "")
		return
	}
	cycle.BloomOn, cycle.ExpectedHarvestOn, cycle.EstimatedKg = bloom, harvest, estimated
	err := s.store.AddCycle(r.Context(), c.Htx, cycle)
	if errors.Is(err, errDuplicate) {
		s.orchardPage(w, r, c, orchard, http.StatusConflict, "Vườn này đã có đợt hoa mang mã "+cycle.CycleCode+".", "")
		return
	}
	if err != nil {
		s.serverError(w, "add cycle", err)
		return
	}
	s.redirect(w, r, "/field/orchards/"+orchard.Code)
}

// advanceCycle moves a cycle one step: from open to harvesting, or from harvesting to closed.
func (s *Server) advanceCycle(w http.ResponseWriter, r *http.Request, c Claims) {
	orchard, ok := s.findOrchard(w, r, c)
	if !ok {
		return
	}
	cycles, err := s.store.ListCycles(r.Context(), c.Htx, orchard.ID)
	if err != nil {
		s.serverError(w, "list cycles", err)
		return
	}
	code := r.PathValue("cycle")
	for _, cycle := range cycles {
		if cycle.CycleCode != code {
			continue
		}
		next, can := nextStatus[cycle.Status]
		if !can {
			s.orchardPage(w, r, c, orchard, http.StatusConflict, "Đợt hoa này đã đóng.", "")
			return
		}
		if _, err := s.store.SetCycleStatus(r.Context(), c.Htx, orchard.ID, code, next); err != nil {
			s.serverError(w, "set cycle status", err)
			return
		}
		s.redirect(w, r, "/field/orchards/"+orchard.Code)
		return
	}
	http.NotFound(w, r)
}

// addLighting records a stretch of night lighting of a LIGHTING cycle that is not closed. Only a manager or an
// officer can mark the electricity as paid in advance by the cooperative: that is money the member owes.
func (s *Server) addLighting(w http.ResponseWriter, r *http.Request, c Claims) {
	orchard, ok := s.findOrchard(w, r, c)
	if !ok {
		return
	}
	if allowed, err := s.mayWriteFor(r, c, orchard); err != nil || !allowed {
		s.refuseWrite(w, err)
		return
	}
	cycles, err := s.store.ListCycles(r.Context(), c.Htx, orchard.ID)
	if err != nil {
		s.serverError(w, "list cycles", err)
		return
	}
	var cycle Cycle
	for _, candidate := range cycles {
		if candidate.CycleCode == r.Form.Get("cycle_code") {
			cycle = candidate
		}
	}
	started, startedOK := parseDay(r.Form.Get("started_on"))
	nights, nightsErr := strconv.Atoi(strings.TrimSpace(r.Form.Get("nights")))
	pillars, pillarsErr := strconv.Atoi(strings.TrimSpace(r.Form.Get("pillars_lit")))
	kwh, kwhErr := strconv.ParseFloat(strings.TrimSpace(r.Form.Get("kwh_consumed")), 64)
	cost, costErr := strconv.ParseInt(strings.TrimSpace(r.Form.Get("electricity_cost_vnd")), 10, 64)
	problem := ""
	switch {
	case cycle.ID == "" || cycle.Kind != "LIGHTING" || cycle.Status == "CLOSED":
		problem = "Chọn một đợt chong đèn chưa đóng của vườn này."
	case !startedOK || started.After(s.today()):
		problem = "Ngày bắt đầu chong đèn là ngày có thật, không sau hôm nay."
	case nightsErr != nil || nights < 1 || nights > maxLightNights:
		problem = "Số đêm là số nguyên từ 1 đến 120."
	case pillarsErr != nil || pillars < 1 || pillars > orchard.PillarCount:
		problem = "Số trụ thắp đèn từ 1 đến " + strconv.Itoa(orchard.PillarCount) + " (số trụ của vườn)."
	case kwhErr != nil || math.IsNaN(kwh) || kwh < 0 || kwh > maxKWh:
		problem = "Điện tiêu thụ là số kWh từ 0 trở lên."
	case costErr != nil || cost < 0 || cost > maxCostVND:
		problem = "Tiền điện là số đồng nguyên, từ 0 trở lên."
	}
	if problem != "" {
		s.orchardPage(w, r, c, orchard, http.StatusUnprocessableEntity, problem, "")
		return
	}
	log := LightingLog{OrchardID: orchard.ID, CycleID: cycle.ID, StartedOn: started, Nights: nights, PillarsLit: pillars,
		KWh: kwh, CostVND: cost, AdvancedByHTX: c.Office() && r.Form.Get("advanced_by_htx") == "on", RecordedBySub: c.Sub, HouseholdID: orchard.HouseholdID}
	if err := s.store.AddLighting(r.Context(), c.Htx, log); err != nil {
		s.serverError(w, "add lighting", err)
		return
	}
	if log.AdvancedByHTX {
		s.sendEvents(r.Context(), c.Htx)
	}
	s.redirect(w, r, "/field/orchards/"+orchard.Code)
}
