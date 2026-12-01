// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// Stocking plans (spec 2026-11-30, Q1): the manager or the officer plans each stocking of a pond, and the ponds of one
// canal route take water on days that do not overlap, so they never draw from the canal at the same time. The seed
// of every planned stocking adds up per season: that is the demand the joint purchase starts from.

const (
	maxIntakeDays   = 30        // a longer window would hold the canal for a whole month
	maxSeedQuantity = 100000000 // post-larvae of one stocking
	maxPlanNoteChar = 200
	plansShown      = 200
	maxPlanAhead    = 2 * 365 // days: a plan further ahead is a typing mistake
)

var (
	seasonPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,19}$`)
	planLabels    = map[string]string{PlanPlanned: "Đã xếp lịch", PlanCancelled: "Đã huỷ"}
)

// PlanRow is one line of the plan list.
type PlanRow struct {
	Plan        CropPlan
	StatusLabel string
	KindLabel   string // a season of an intensive pond, or an extra stocking of a QCCT one
}

// PlansPage is the data of the plan list.
type PlansPage struct {
	Rows    []PlanRow
	Demands []SeasonDemand
	Ponds   []Pond // the active ponds that have a canal route, for the form
	Season  string // the season filter, "" for every season
	CanEdit bool
	Today   time.Time
}

func kindLabel(mode string) string {
	if mode == ModeExtensive {
		return "Đợt thả bổ sung"
	}
	return "Vụ nuôi"
}

func (s *Server) plansPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
	season := r.Form.Get("season")
	if season != "" && !seasonPattern.MatchString(season) {
		season = ""
	}
	plans, err := s.store.ListPlans(r.Context(), c.Htx, season, plansShown)
	if err != nil {
		s.serverError(w, "list plans", err)
		return
	}
	demands, err := s.store.SeasonDemands(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "season demands", err)
		return
	}
	page := PlansPage{Demands: demands, Season: season, CanEdit: c.Has("manager") || c.Has("officer"), Today: vietnamDay(s.cfg.Now())}
	for _, p := range plans {
		page.Rows = append(page.Rows, PlanRow{Plan: p, StatusLabel: planLabels[p.Status], KindLabel: kindLabel(p.FarmingMode)})
	}
	if page.CanEdit {
		ponds, err := s.store.ListPonds(r.Context(), c.Htx)
		if err != nil {
			s.serverError(w, "list ponds", err)
			return
		}
		for _, p := range ponds {
			if p.Active && p.CanalCode != "" {
				page.Ponds = append(page.Ponds, p)
			}
		}
	}
	s.render(w, r, status, "plans", "Lịch thả giống", errMsg, "", page)
}

func (s *Server) listPlans(w http.ResponseWriter, r *http.Request, c Claims) {
	s.plansPage(w, r, c, http.StatusOK, "")
}

func parseDay(value string) (time.Time, bool) {
	t, err := time.Parse(dateLayout, strings.TrimSpace(value))
	return t, err == nil
}

// addPlan checks the form, then lets the store save the plan only when no other plan on the canal takes water on
// one of its days.
func (s *Server) addPlan(w http.ResponseWriter, r *http.Request, c Claims) {
	bad := func(msg string) { s.plansPage(w, r, c, http.StatusUnprocessableEntity, msg) }
	plan := CropPlan{
		PondCode:      r.Form.Get("pond_code"),
		SeasonCode:    strings.TrimSpace(r.Form.Get("season_code")),
		Note:          strings.TrimSpace(r.Form.Get("note")),
		CreatedBySub:  c.Sub,
		CreatedByName: c.Name,
	}
	var okFrom, okTo, okStock bool
	plan.IntakeFrom, okFrom = parseDay(r.Form.Get("intake_from"))
	plan.IntakeTo, okTo = parseDay(r.Form.Get("intake_to"))
	plan.StockOn, okStock = parseDay(r.Form.Get("stock_on"))
	quantity, quantityErr := strconv.Atoi(strings.TrimSpace(r.Form.Get("seed_quantity")))
	today := vietnamDay(s.cfg.Now())
	switch {
	case !ValidPondCode(plan.PondCode):
		bad("Chọn ao cần xếp lịch.")
		return
	case !seasonPattern.MatchString(plan.SeasonCode):
		bad(`Mã vụ gồm chữ, số, "-" hoặc "_", tối đa 20 ký tự (ví dụ 2027-V1).`)
		return
	case !okFrom || !okTo || !okStock:
		bad("Nhập đủ ngày bắt đầu lấy nước, ngày lấy nước xong và ngày thả giống.")
		return
	case plan.IntakeFrom.Before(today):
		bad("Ngày bắt đầu lấy nước không được trước hôm nay.")
		return
	case plan.IntakeFrom.After(today.AddDate(0, 0, maxPlanAhead)):
		bad("Chỉ xếp lịch trong vòng hai năm tới.")
		return
	case plan.IntakeTo.Before(plan.IntakeFrom):
		bad("Ngày lấy nước xong phải từ ngày bắt đầu lấy nước trở đi.")
		return
	case plan.IntakeTo.After(plan.IntakeFrom.AddDate(0, 0, maxIntakeDays-1)):
		bad("Một lần lấy nước dài tối đa 30 ngày.")
		return
	case plan.StockOn.Before(plan.IntakeFrom):
		bad("Ngày thả giống phải từ ngày bắt đầu lấy nước trở đi.")
		return
	case plan.StockOn.After(plan.IntakeFrom.AddDate(0, 0, maxPlanAhead)):
		bad("Ngày thả giống quá xa ngày lấy nước.")
		return
	case quantityErr != nil || quantity <= 0 || quantity > maxSeedQuantity:
		bad("Số lượng giống là số nguyên con, lớn hơn 0.")
		return
	case utf8.RuneCountInString(plan.Note) > maxPlanNoteChar:
		bad("Ghi chú tối đa 200 ký tự.")
		return
	}
	plan.SeedQuantity = quantity
	pond, found, err := s.store.GetPond(r.Context(), c.Htx, plan.PondCode)
	if err != nil {
		s.serverError(w, "get pond", err)
		return
	}
	if !found || !pond.Active {
		bad("Ao này không có hoặc đã ngừng.")
		return
	}
	_, clash, err := s.store.CreatePlan(r.Context(), c.Htx, plan)
	switch {
	case err == errNoCanal:
		bad("Ao chưa gắn tuyến kênh. Gắn tuyến kênh ở trang ao trước khi xếp lịch.")
		return
	case err != nil:
		s.serverError(w, "create plan", err)
		return
	case clash != nil:
		s.plansPage(w, r, c, http.StatusConflict, "Trùng lịch lấy nước: ao "+clash.PondCode+" cùng tuyến kênh đã lấy nước từ "+
			clash.IntakeFrom.Format("02/01/2006")+" đến "+clash.IntakeTo.Format("02/01/2006")+". Chọn ngày khác để các ao lấy nước lệch nhau.")
		return
	}
	s.redirect(w, r, "/plans")
}

func (s *Server) cancelPlan(w http.ResponseWriter, r *http.Request, c Claims) {
	id := r.PathValue("id")
	if !uuidPattern.MatchString(id) {
		http.NotFound(w, r)
		return
	}
	done, err := s.store.CancelPlan(r.Context(), c.Htx, id)
	if err != nil {
		s.serverError(w, "cancel plan", err)
		return
	}
	if !done {
		s.plansPage(w, r, c, http.StatusConflict, "Lịch này không còn ở trạng thái đã xếp, nên không huỷ được.")
		return
	}
	s.redirect(w, r, "/plans")
}
