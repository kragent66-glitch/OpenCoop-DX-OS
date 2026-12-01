// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"
)

const (
	lowOxygenWindow = 60 * time.Minute // the average of the last hour of readings
	maxSuggestions  = 10               // the limit of one answer (docs/miniapps.md)
	watchParallel   = 4                // ponds read at the same time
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
// Called with `subject=pond:<code>` (the agent forwarding a threshold event) it judges that pond's newest reading instead.
func (s *Server) pondWatch(w http.ResponseWriter, r *http.Request, c Claims) {
	if subject := r.URL.Query().Get("subject"); subject != "" {
		s.pondWatchEvent(w, r, c, subject)
		return
	}
	ponds, err := s.store.ListPonds(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "list ponds", err)
		return
	}
	var active []Pond
	for _, pond := range ponds {
		if pond.Active {
			active = append(active, pond)
		}
	}
	if len(active) > maxPondsWatched {
		active = active[:maxPondsWatched]
	}
	since := s.cfg.Now().Add(-lowOxygenWindow)
	found := []suggestion{}
	read, failed := 0, 0
	// A few ponds at a time: the core's budget is shared with every page, and the agent waits for the answer.
	for start := 0; start < len(active) && len(found) < maxSuggestions && r.Context().Err() == nil; start += watchParallel {
		chunk := active[start:min(start+watchParallel, len(active))]
		averages := make([]float64, len(chunk))
		hasReading := make([]bool, len(chunk))
		errs := make([]error, len(chunk))
		var wait sync.WaitGroup
		for i, pond := range chunk {
			wait.Add(1)
			go func() {
				defer wait.Done()
				readings, err := s.core.PondReadings(r.Context(), Caller{Htx: c.Htx}, pond.Code, "dissolved_oxygen", since, 0)
				if err != nil {
					errs[i] = err
					return
				}
				averages[i], hasReading[i] = AverageOf(readings)
			}()
		}
		wait.Wait()
		for i, pond := range chunk {
			if errs[i] != nil {
				failed++
				s.logf("pond-watch: readings of %s: %v", pond.Code, errs[i]) // one pond failing must not hide the others
				continue
			}
			read++
			if !hasReading[i] || averages[i] >= lowOxygenMgL || len(found) == maxSuggestions {
				continue
			}
			found = append(found, suggestion{
				Action:   lowOxygenAction,
				Payload:  map[string]any{"pond_code": pond.Code},
				Labels:   map[string]string{"avg_do": number(averages[i])},
				ReasonVI: fmt.Sprintf("Ao %s: oxy hòa tan trung bình %s mg/L trong 60 phút qua, dưới ngưỡng %.0f mg/L.", pond.Code, number(averages[i]), lowOxygenMgL),
				Subjects: []string{pond.Code},
			})
		}
	}
	notReached := 0
	if r.Context().Err() != nil { // the deadline ended the run: the ponds it never started count as failed
		notReached = len(active) - read - failed
		failed += notReached
	}
	if failed > 0 {
		s.logf("pond-watch: %d ponds, read %d, failed %d (not reached: %d)", len(active), read, failed, notReached)
	}
	if read == 0 && failed > 0 {
		// Blind: say so, so the agent records a failed run and tries again, instead of a healthy run with nothing to report.
		messageVI(w, http.StatusBadGateway, "Chưa đọc được số đo của ao nào từ lõi.")
		return
	}
	// The reminders need no core call: they come from the app's own tables, after the oxygen alerts.
	reminders, err := s.reminderSuggestions(r, c, active, maxSuggestions-len(found))
	if err != nil {
		s.logf("pond-watch: reminders: %v", err) // the oxygen alerts still go out
	}
	found = append(found, reminders...)
	writeJSON(w, http.StatusOK, map[string]any{"suggestions": found})
}

// pondWatchEvent answers one threshold event: the core saw a reading below the alert, so the newest reading of the last
// hour of that pond decides, not the average (a drop to 3.2 after 6.0 is an alert even though the hour averages 4.6).
// A pond that is not active in the agent's cooperative, or has no reading in the hour, gets no suggestion.
func (s *Server) pondWatchEvent(w http.ResponseWriter, r *http.Request, c Claims, subject string) {
	code, isPond := strings.CutPrefix(subject, "pond:")
	if !isPond || !ValidPondCode(code) {
		messageVI(w, http.StatusBadRequest, "Chủ đề sự kiện phải có dạng pond:<mã ao>.")
		return
	}
	found := []suggestion{}
	pond, exists, err := s.store.GetPond(r.Context(), c.Htx, code)
	if err != nil {
		s.serverError(w, "get pond", err)
		return
	}
	if exists && pond.Active {
		since := s.cfg.Now().Add(-lowOxygenWindow)
		readings, err := s.core.PondReadings(r.Context(), Caller{Htx: c.Htx}, pond.Code, "dissolved_oxygen", since, 0)
		if err != nil {
			s.logf("pond-watch: readings of %s: %v", pond.Code, err)
			messageVI(w, http.StatusBadGateway, "Chưa đọc được số đo của ao từ lõi.")
			return
		}
		if newest, ok := newestSince(readings, since); ok && newest.Value < lowOxygenMgL {
			found = append(found, suggestion{
				Action:   lowOxygenAction,
				Payload:  map[string]any{"pond_code": pond.Code},
				Labels:   map[string]string{"avg_do": number(newest.Value)},
				ReasonVI: fmt.Sprintf("Ao %s: số đo oxy hòa tan mới nhất là %s mg/L, dưới ngưỡng %.0f mg/L.", pond.Code, number(newest.Value), lowOxygenMgL),
				Subjects: []string{pond.Code},
			})
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"suggestions": found})
}

// newestSince is the latest reading taken at or after `since`, whatever the order of the answer.
func newestSince(readings []Reading, since time.Time) (Reading, bool) {
	var newest Reading
	ok := false
	for _, r := range readings {
		if !r.TS.Before(since) && (!ok || r.TS.After(newest.TS)) {
			newest, ok = r, true
		}
	}
	return newest, ok
}

func messageVI(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"message_vi": message})
}

// notifyLowOxygen runs after a person approved the proposal. The web calls it with the token of its executor and the
// approver in the X-Dxos-Acting-* headers; it checks its own rules again, then tells the managers and officers of the
// approver's cooperative through the core, in app mode.
func (s *Server) notifyLowOxygen(w http.ResponseWriter, r *http.Request, c Claims) {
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
	// One call for both roles: either both are told or neither is, so a failure never leaves a half-sent notification
	// behind a proposal that is marked failed. No link: the managers' and the officers' areas have different addresses.
	note := Notification{
		Roles: []string{"manager", "officer"},
		Title: "Ao " + pond.Code + " thiếu oxy",
		Body:  fmt.Sprintf("Oxy hòa tan ở ao %s (%s) đang dưới %.0f mg/L. Kiểm tra máy sục khí và số đo ở mục Ao nuôi.", pond.Code, pond.Name, lowOxygenMgL),
	}
	if err := s.core.Notify(r.Context(), Caller{Htx: c.Htx}, note); err != nil {
		s.logf("notify: %v", err)
		messageVI(w, http.StatusFailedDependency, "Lõi chưa gửi được thông báo.")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"notified": []string{"manager", "officer"}})
}
