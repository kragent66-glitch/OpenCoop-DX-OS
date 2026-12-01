// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"time"
)

// Reminders of the pond-watch worker (spec 2026-11-30, section 4): the disease-watch windows after stocking and a
// harvest scheduled inside a drug withdrawal. Like the oxygen alert, the worker only suggests; a person approves, and
// then the action tells the office and the pond's household.

const (
	reminderAction    = "notify_pond_reminder"
	reminderEarly     = "MILESTONE_20" // day 20: the 20 to 45 day window starts
	reminderLate      = "MILESTONE_60" // day 60: the 60 to 65 day window starts
	reminderWithdraw  = "WITHDRAWAL_HARVEST"
	withdrawLookahead = 14 // days: a harvest this close that falls inside the withdrawal is flagged
)

var reminderTexts = map[string]struct{ title, body string }{
	reminderEarly: {"Ao %s: bắt đầu giai đoạn giám sát 20 đến 45 ngày",
		"Lô giống thả ngày %s ở ao %s vừa qua 20 ngày. Đây là giai đoạn tôm dễ phát bệnh: kiểm tra tôm và nước hằng ngày, báo bệnh ngay khi thấy dấu hiệu lạ."},
	reminderLate: {"Ao %s: bắt đầu giai đoạn giám sát 60 đến 65 ngày",
		"Lô giống thả ngày %s ở ao %s vừa qua 60 ngày. Theo dõi sát tôm và nước tới ngày 65, chuẩn bị báo thu nếu tôm đạt cỡ."},
	reminderWithdraw: {"Ao %s: lịch thu rơi vào thời gian ngưng thuốc",
		"Ao %s có lịch thu ngày %s nhưng còn ngưng thuốc tới hết ngày %s. Lùi lịch thu hoặc huỷ lịch; khoá đỏ sẽ chặn cân và đóng lô."},
}

// latestStocking is the newest seed batch of each pond.
func latestStocking(batches []SeedBatch) map[string]SeedBatch {
	out := map[string]SeedBatch{}
	for _, b := range batches {
		if old, ok := out[b.PondCode]; !ok || b.StockedOn.After(old.StockedOn) {
			out[b.PondCode] = b
		}
	}
	return out
}

func daysBetween(from, to time.Time) int { return int(to.Sub(from).Hours() / 24) }

// reminderSuggestions builds the reminders of today for the active ponds, at most room of them. A milestone is
// suggested on its first day only, so with the agent's 24-hour rule each window is announced once.
func (s *Server) reminderSuggestions(r *http.Request, c Claims, active []Pond, room int) ([]suggestion, error) {
	if room <= 0 {
		return nil, nil
	}
	today := vietnamDay(s.cfg.Now())
	batches, err := s.store.ListSeedBatches(r.Context(), c.Htx, batchesShown)
	if err != nil {
		return nil, err
	}
	schedules, err := s.store.ListSchedules(r.Context(), c.Htx, schedulesShown)
	if err != nil {
		return nil, err
	}
	byCode := map[string]Pond{}
	for _, p := range active {
		byCode[p.Code] = p
	}
	var out []suggestion
	add := func(sg suggestion) {
		if len(out) < room {
			out = append(out, sg)
		}
	}
	stocked := latestStocking(batches)
	for _, p := range active {
		b, ok := stocked[p.Code]
		if !ok {
			continue
		}
		kind := ""
		switch daysBetween(b.StockedOn, today) {
		case 20:
			kind = reminderEarly
		case 60:
			kind = reminderLate
		}
		if kind != "" {
			add(suggestion{Action: reminderAction, Payload: map[string]any{"pond_code": p.Code, "reminder": kind},
				Labels:   map[string]string{"stocked_on": b.StockedOn.Format("02/01/2006")},
				ReasonVI: fmt.Sprintf("Ao %s: lô giống thả ngày %s đã được %d ngày.", p.Code, b.StockedOn.Format("02/01/2006"), daysBetween(b.StockedOn, today)),
				Subjects: []string{p.Code + ":" + b.ID + ":" + kind}})
		}
	}
	for _, sc := range schedules {
		p, ok := byCode[sc.PondCode]
		if !ok || (sc.Status != "PLANNED" && sc.Status != "OFFERED") || sc.PlannedOn.Before(today) ||
			sc.PlannedOn.After(today.AddDate(0, 0, withdrawLookahead)) || !inWithdrawal(p, sc.PlannedOn) {
			continue
		}
		add(suggestion{Action: reminderAction, Payload: map[string]any{"pond_code": p.Code, "reminder": reminderWithdraw},
			Labels: map[string]string{"planned_on": sc.PlannedOn.Format("02/01/2006"), "withdrawal_until": p.WithdrawalUntil.Format("02/01/2006")},
			ReasonVI: fmt.Sprintf("Ao %s có lịch thu ngày %s nhưng còn ngưng thuốc tới hết ngày %s.", p.Code, sc.PlannedOn.Format("02/01/2006"),
				p.WithdrawalUntil.Format("02/01/2006")),
			Subjects: []string{p.Code + ":" + sc.ID}})
	}
	return out, nil
}

// notifyPondReminder runs after a person approved a reminder. It checks the reason again (the pond may have been
// harvested, the schedule moved, the drug corrected), then tells the office and, when the pond has an account on file,
// its household.
func (s *Server) notifyPondReminder(w http.ResponseWriter, r *http.Request, c Claims) {
	var body struct {
		PondCode string `json:"pond_code"`
		Reminder string `json:"reminder"`
	}
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&body); err != nil || !ValidPondCode(body.PondCode) {
		messageVI(w, http.StatusBadRequest, "Thiếu hoặc sai mã ao.")
		return
	}
	text, known := reminderTexts[body.Reminder]
	if !known {
		messageVI(w, http.StatusBadRequest, "Loại nhắc việc không hợp lệ.")
		return
	}
	pond, found, err := s.store.GetPond(r.Context(), c.Htx, body.PondCode)
	if err != nil {
		s.serverError(w, "get pond", err)
		return
	}
	if !found || !pond.Active {
		messageVI(w, http.StatusNotFound, "Không có ao này đang nuôi trong HTX.")
		return
	}
	var title, msg string
	switch body.Reminder {
	case reminderWithdraw:
		schedules, err := s.store.ListSchedules(r.Context(), c.Htx, schedulesShown)
		if err != nil {
			s.serverError(w, "list schedules", err)
			return
		}
		var clash *HarvestSchedule
		for i, sc := range schedules {
			if sc.PondCode == pond.Code && (sc.Status == "PLANNED" || sc.Status == "OFFERED") && inWithdrawal(pond, sc.PlannedOn) {
				clash = &schedules[i]
				break
			}
		}
		if clash == nil {
			messageVI(w, http.StatusConflict, "Lịch thu của ao này không còn rơi vào thời gian ngưng thuốc.")
			return
		}
		title = fmt.Sprintf(text.title, pond.Code)
		msg = fmt.Sprintf(text.body, pond.Code, clash.PlannedOn.Format("02/01/2006"), pond.WithdrawalUntil.Format("02/01/2006"))
	default:
		batches, err := s.store.ListSeedBatches(r.Context(), c.Htx, batchesShown)
		if err != nil {
			s.serverError(w, "list seed batches", err)
			return
		}
		b, ok := latestStocking(batches)[pond.Code]
		if !ok {
			messageVI(w, http.StatusConflict, "Ao này chưa có lô giống nào.")
			return
		}
		title = fmt.Sprintf(text.title, pond.Code)
		msg = fmt.Sprintf(text.body, b.StockedOn.Format("02/01/2006"), pond.Code)
	}
	if err := s.core.Notify(r.Context(), Caller{Htx: c.Htx}, Notification{Roles: []string{"manager", "officer"}, Title: title, Body: msg}); err != nil {
		s.logf("notify reminder: %v", err)
		messageVI(w, http.StatusFailedDependency, "Lõi chưa gửi được thông báo.")
		return
	}
	notified := []string{"manager", "officer"}
	if pond.HouseholdUserID != "" { // best effort: the office has been told already
		if err := s.core.Notify(r.Context(), Caller{Htx: c.Htx}, Notification{Users: []string{pond.HouseholdUserID}, Title: title, Body: msg}); err != nil {
			s.logf("notify reminder to household: %v", err)
		} else {
			notified = append(notified, "household")
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"notified": notified, "reminder": body.Reminder, "pond_code": pond.Code})
}
