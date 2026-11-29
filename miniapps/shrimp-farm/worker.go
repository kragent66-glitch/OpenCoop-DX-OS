// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"time"
)

const (
	lowOxygenWindow = 60 * time.Minute // the average of the last hour of readings
	maxSuggestions  = 10               // the limit of one answer (docs/miniapps.md)
	maxPondsWatched = 200              // the core allows 300 calls a minute to an app; one call per pond
	lowOxygenAction = "notify_low_oxygen"
)

// suggestion is one item of the answer of an agent worker (docs/miniapps.md, "Worker nền").
type suggestion struct {
	Action   string            `json:"action"`
	Payload  map[string]any    `json:"payload"`
	Labels   map[string]string `json:"labels"`
	ReasonVI string            `json:"reason_vi"`
	Subjects []string          `json:"subjects"`
}

// pondWatch is the worker: for each active pond it reads the last hour of dissolved oxygen, and when the average is
// under 4 mg/L it suggests notifying the managers. It only suggests; a person approves, and then the action route runs.
// The cooperative is the htx_code claim of the agent's token, and the core is called in app mode for it.
func (s *Server) pondWatch(w http.ResponseWriter, r *http.Request, c Claims) {
	ponds, err := s.store.ListPonds(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "list ponds", err)
		return
	}
	since := s.cfg.Now().Add(-lowOxygenWindow)
	found := []suggestion{}
	watched := 0
	for _, pond := range ponds {
		if !pond.Active {
			continue
		}
		if watched++; watched > maxPondsWatched || len(found) == maxSuggestions {
			break
		}
		readings, err := s.core.PondReadings(r.Context(), Caller{Htx: c.Htx}, pond.Code, "dissolved_oxygen", since)
		if err != nil {
			s.logf("pond-watch: readings of %s: %v", pond.Code, err) // one pond failing must not hide the others
			continue
		}
		avg, ok := AverageOf(readings)
		if !ok || avg >= lowOxygenMgL {
			continue
		}
		found = append(found, suggestion{
			Action:   lowOxygenAction,
			Payload:  map[string]any{"pond_code": pond.Code},
			Labels:   map[string]string{"avg_do": number(avg)},
			ReasonVI: fmt.Sprintf("Ao %s: oxy hòa tan trung bình %s mg/L trong 60 phút qua, dưới ngưỡng %.0f mg/L.", pond.Code, number(avg), lowOxygenMgL),
			Subjects: []string{pond.Code},
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"suggestions": found})
}

func messageVI(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"message_vi": message})
}

// notifyLowOxygen runs after a person approved the proposal. The web calls it with the token of its executor and the
// approver in the X-Dxos-Acting-* headers; it checks its own rules again, then tells the managers and officers of the
// approver's cooperative through the core, in app mode.
func (s *Server) notifyLowOxygen(w http.ResponseWriter, r *http.Request, c Claims) {
	if !c.Actor {
		messageVI(w, http.StatusForbidden, "Hành động này chỉ chạy sau khi có người duyệt đề xuất.")
		return
	}
	var body struct {
		PondCode string `json:"pond_code"`
	}
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&body); err != nil || !ValidPondCode(body.PondCode) {
		messageVI(w, http.StatusBadRequest, "Thiếu hoặc sai mã ao.")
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
	for _, role := range []string{"manager", "officer"} {
		note := Notification{
			Roles: []string{role},
			Title: "Ao " + pond.Code + " thiếu oxy",
			Body:  fmt.Sprintf("Oxy hòa tan ở ao %s (%s) đang dưới %.0f mg/L. Kiểm tra máy sục khí và số đo.", pond.Code, pond.Name, lowOxygenMgL),
			Link:  "/" + role + "/apps/shrimp-farm/ponds/" + pond.Code,
		}
		if err := s.core.Notify(r.Context(), Caller{Htx: c.Htx}, note); err != nil {
			s.logf("notify %s: %v", role, err)
			messageVI(w, http.StatusFailedDependency, "Lõi chưa gửi được thông báo.")
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"notified": []string{"manager", "officer"}})
}
