// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"sort"
	"strings"
)

// The orchard-and-cold-watch worker (spec, section 4). Every 30 minutes the agent calls it with the cooperative's agent
// token; it reads, and only suggests. A person approves a suggestion, then the web calls the action route with the
// actor's token, and only then is anyone notified.

const (
	maxSuggestions     = 10 // the limit of one answer (docs/miniapps.md, "Worker nền")
	harvestWindowDays  = 7  // cycles whose expected harvest is within a week
	codeExpiryDays     = 30 // codes that expire within a month
	actionColdRoom     = "notify_cold_room"
	actionHarvestReady = "notify_harvest_ready"
	actionCodeExpiry   = "notify_code_expiry"
)

// watchedMarkets are the export markets whose interval the worker follows (spec, section 4.2).
var watchedMarkets = []string{"CN", "EU"}

// suggestion is one item of the answer of an agent worker (docs/miniapps.md, "Worker nền").
type suggestion struct {
	Action   string            `json:"action"`
	Payload  map[string]any    `json:"payload"`
	Labels   map[string]string `json:"labels"`
	ReasonVI string            `json:"reason_vi"`
	Subjects []string          `json:"subjects"`
}

// watch is the worker. The cooperative is the htx_code claim of the agent's token; the core is called in app mode.
// An alert already suggested today (watch_alerts) is not suggested again, which also keeps the core's limit of 30
// notifications an hour out of reach of the worker alone.
func (s *Server) watch(w http.ResponseWriter, r *http.Request, c Claims) {
	ctx, today := r.Context(), s.today()
	if _, err := s.flushEvents(ctx, c.Htx); err != nil {
		s.logf("watch: events wait for the next run: %v", err) // the watch itself goes on
	}
	found := []suggestion{}
	add := func(key string, sg suggestion) error {
		if len(found) >= maxSuggestions {
			return nil
		}
		fresh, err := s.store.ClaimAlert(ctx, c.Htx, key, today)
		if err != nil || !fresh {
			return err
		}
		found = append(found, sg)
		return nil
	}

	// 1. Cold rooms out of their range, judged on a current reading only.
	rooms, err := s.store.ListColdRooms(ctx, c.Htx)
	if err != nil {
		s.serverError(w, "list cold rooms", err)
		return
	}
	coldBlind := false
	if len(rooms) > 0 {
		latest, err := s.core.LatestColdRooms(ctx, Caller{Htx: c.Htx})
		if err != nil {
			coldBlind = true
			s.logf("watch: cold room readings: %v", err)
		}
		for _, room := range rooms {
			temp := latest[room.Code].Temperature
			if !room.Active || AssessCold(room, temp, s.cfg.Now()) != ColdAlert {
				continue
			}
			err := add("cold:"+room.Code, suggestion{Action: actionColdRoom, Payload: map[string]any{"cold_room_code": room.Code},
				Labels:   map[string]string{"temperature": number(temp.Value)},
				ReasonVI: fmt.Sprintf("Kho lạnh %s đang %s °C, ngoài ngưỡng %s đến %s °C.", room.Code, number(temp.Value), number(room.MinTempC), number(room.MaxTempC)),
				Subjects: []string{room.Code}})
			if err != nil {
				s.serverError(w, "claim alert", err)
				return
			}
		}
	}

	// 2. Orchards to harvest within a week whose interval for CN or EU has passed today.
	for _, market := range watchedMarkets {
		orchards, err := s.readyOrchards(r, c.Htx, market)
		if err != nil {
			s.serverError(w, "ready orchards", err)
			return
		}
		if len(orchards) == 0 {
			continue
		}
		list := strings.Join(orchards, ", ")
		err = add("harvest:"+market+":"+list, suggestion{Action: actionHarvestReady, Payload: map[string]any{"market": market},
			Labels:   map[string]string{"orchards": list},
			ReasonVI: fmt.Sprintf("Vườn %s sắp thu trong %d ngày và đã hết thời gian cách ly cho thị trường %s.", list, harvestWindowDays, market),
			Subjects: orchards})
		if err != nil {
			s.serverError(w, "claim alert", err)
			return
		}
	}

	// 3. Growing-area and packing facility codes that expire within 30 days.
	codes, err := s.store.ExpiringCodes(ctx, c.Htx, today, today.AddDate(0, 0, codeExpiryDays))
	if err != nil {
		s.serverError(w, "expiring codes", err)
		return
	}
	for _, code := range codes {
		err := add(code.Kind+":"+code.Code, suggestion{Action: actionCodeExpiry, Payload: map[string]any{"kind": code.Kind, "code": code.Code},
			Labels:   map[string]string{"valid_to": code.ValidTo.Format("02/01/2006")},
			ReasonVI: fmt.Sprintf("%s %s hết hiệu lực ngày %s.", codeKindLabel(code.Kind), code.Code, code.ValidTo.Format("02/01/2006")),
			Subjects: []string{code.Code}})
		if err != nil {
			s.serverError(w, "claim alert", err)
			return
		}
	}
	if coldBlind && len(found) == 0 {
		// Blind on the cold rooms and nothing else to say: a failed run, so the agent tries again.
		messageVI(w, http.StatusBadGateway, "Chưa đọc được số đo kho lạnh từ lõi.")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"suggestions": found})
}

func codeKindLabel(kind string) string {
	if kind == "phc" {
		return "Mã cơ sở đóng gói"
	}
	return "Mã vùng trồng"
}

// readyOrchards are the orchards with a cycle to harvest within the week that could deliver to market today: their
// sprays pass the PHI gate for it and, when the market requires a growing-area code, their code lists the market and
// is valid today. The gates decide again when the fruit is weighed and the lot made.
func (s *Server) readyOrchards(r *http.Request, htx, market string) ([]string, error) {
	ctx, today := r.Context(), s.today()
	soon, err := s.store.HarvestSoon(ctx, htx, today, today.AddDate(0, 0, harvestWindowDays))
	if err != nil || len(soon) == 0 {
		return nil, err
	}
	markets, err := s.store.ListMarkets(ctx, htx)
	if err != nil {
		return nil, err
	}
	requiresPUC, known := false, false
	for _, m := range markets {
		if m.Code == market && m.Active {
			requiresPUC, known = m.RequiresPUC, true
		}
	}
	if !known {
		return nil, nil
	}
	orchards, err := s.store.ListOrchards(ctx, htx)
	if err != nil {
		return nil, err
	}
	areas, err := s.store.ListGrowingAreas(ctx, htx)
	if err != nil {
		return nil, err
	}
	pucOK := map[string]bool{} // orchard code -> its code allows the market today
	for _, o := range orchards {
		for _, a := range areas {
			if a.ID == o.PUCID && allows(a.AllowedMarkets, market) && !today.Before(a.ValidFrom) && !today.After(a.ValidTo) {
				pucOK[o.Code] = true
			}
		}
	}
	seen := map[string]bool{}
	var ready []string
	for _, h := range soon {
		if seen[h.OrchardCode] || (requiresPUC && !pucOK[h.OrchardCode]) {
			continue
		}
		seen[h.OrchardCode] = true
		sprays, err := s.store.SprayFacts(ctx, htx, h.OrchardID, market, today)
		if err != nil {
			return nil, err
		}
		if CheckPHI(market, today, sprays) == nil {
			ready = append(ready, h.OrchardCode)
		}
	}
	sort.Strings(ready)
	return ready, nil
}

// decodeAction reads the JSON body of an action into out, refusing unknown fields.
func decodeAction(r *http.Request, out any) error {
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	return decoder.Decode(out)
}

// notifyOffice sends one notification to the managers and officers in app mode; the core's hourly limit is a 424.
func (s *Server) notifyOffice(w http.ResponseWriter, r *http.Request, c Claims, roles []string, title, body string) {
	err := s.core.Notify(r.Context(), Caller{Htx: c.Htx}, Notification{Roles: roles, Title: title, Body: body})
	var failure *CoreError
	switch {
	case errors.As(err, &failure) && failure.Status == http.StatusTooManyRequests:
		messageVI(w, http.StatusFailedDependency, "Lõi đang giới hạn thông báo (30 thông báo mỗi giờ cho mỗi app). Hãy thử lại sau.")
		return
	case err != nil:
		s.logf("notify: %v", err)
		messageVI(w, http.StatusFailedDependency, "Lõi chưa gửi được thông báo.")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"notified": roles})
}

// notifyColdRoom runs after a person approved: it reads the room again and tells the managers and officers.
func (s *Server) notifyColdRoom(w http.ResponseWriter, r *http.Request, c Claims) {
	var body struct {
		Code string `json:"cold_room_code"`
	}
	if err := decodeAction(r, &body); err != nil || !ValidCode(body.Code) {
		messageVI(w, http.StatusBadRequest, "Thiếu hoặc sai mã kho lạnh.")
		return
	}
	room, found, err := s.store.GetColdRoom(r.Context(), c.Htx, body.Code)
	if err != nil {
		s.serverError(w, "get cold room", err)
		return
	}
	if !found || !room.Active {
		messageVI(w, http.StatusNotFound, "Không có kho lạnh này đang dùng trong HTX.")
		return
	}
	s.notifyOffice(w, r, c, []string{"manager", "officer"}, "Kho lạnh "+room.Code+" ngoài ngưỡng nhiệt độ",
		fmt.Sprintf("Nhiệt độ kho %s (%s) ra ngoài ngưỡng %s đến %s °C. Kiểm tra máy lạnh và hàng trong kho ở mục Kho lạnh.",
			room.Code, room.Name, number(room.MinTempC), number(room.MaxTempC)))
}

// notifyHarvestReady tells the office which orchards can deliver to the market, computed again at approval time.
func (s *Server) notifyHarvestReady(w http.ResponseWriter, r *http.Request, c Claims) {
	var body struct {
		Market string `json:"market"`
	}
	if err := decodeAction(r, &body); err != nil || !marketPattern.MatchString(body.Market) {
		messageVI(w, http.StatusBadRequest, "Thiếu hoặc sai mã thị trường.")
		return
	}
	orchards, err := s.readyOrchards(r, c.Htx, body.Market)
	if err != nil {
		s.serverError(w, "ready orchards", err)
		return
	}
	if len(orchards) == 0 {
		messageVI(w, http.StatusConflict, "Không còn vườn nào sắp thu đã hết thời gian cách ly cho thị trường này.")
		return
	}
	s.notifyOffice(w, r, c, []string{"manager", "officer"}, "Vườn sẵn sàng thu cho thị trường "+body.Market,
		fmt.Sprintf("Vườn %s sắp thu trong %d ngày và đã hết thời gian cách ly cho thị trường %s. Khi cân, hệ thống vẫn kiểm lại cách ly.",
			strings.Join(orchards, ", "), harvestWindowDays, body.Market))
}

// notifyCodeExpiry reminds the managers that a code expires soon.
func (s *Server) notifyCodeExpiry(w http.ResponseWriter, r *http.Request, c Claims) {
	var body struct {
		Kind string `json:"kind"`
		Code string `json:"code"`
	}
	if err := decodeAction(r, &body); err != nil || (body.Kind != "puc" && body.Kind != "phc") || !certCodePattern.MatchString(body.Code) {
		messageVI(w, http.StatusBadRequest, "Thiếu hoặc sai loại mã hoặc mã.")
		return
	}
	var validTo string
	if body.Kind == "puc" {
		area, found, err := s.store.GetGrowingArea(r.Context(), c.Htx, body.Code)
		if err != nil {
			s.serverError(w, "get growing area", err)
			return
		}
		if found {
			validTo = area.ValidTo.Format("02/01/2006")
		}
	} else {
		facility, found, err := s.store.GetFacility(r.Context(), c.Htx, body.Code)
		if err != nil {
			s.serverError(w, "get facility", err)
			return
		}
		if found {
			validTo = facility.ValidTo.Format("02/01/2006")
		}
	}
	if validTo == "" {
		messageVI(w, http.StatusNotFound, "Không có mã này trong HTX.")
		return
	}
	s.notifyOffice(w, r, c, []string{"manager"}, codeKindLabel(body.Kind)+" "+body.Code+" sắp hết hiệu lực",
		fmt.Sprintf("%s %s hết hiệu lực ngày %s. Lô xuất cần mã này sẽ bị chặn sau ngày đó; hãy gia hạn và cập nhật ở mục Mã vùng trồng và đóng gói.",
			codeKindLabel(body.Kind), body.Code, validTo))
}
