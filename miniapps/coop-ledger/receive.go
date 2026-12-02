// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
)

// The receivers of events.receive (spec section 4 and 8). The web relays an outbox row to POST /events/<name> with the
// actor client's token; a rule of rules.go says what the topic does to the ledger. Every answer is one the web maps for the
// outbox: 2xx delivered, 5xx and 429 retried, any other 4xx permanent.

type incomingEvent struct {
	RawID   eventID        `json:"id"`
	ID      int64          `json:"-"`
	Htx     string         `json:"htx_code"`
	Topic   string         `json:"topic"`
	Subject string         `json:"subject"`
	Payload map[string]any `json:"payload"`
}

// eventID is the outbox row id as it arrives: the web relay sends it as a decimal string (core.outbox.id is bigint), and a
// JSON number is accepted too.
type eventID int64

func (e *eventID) UnmarshalJSON(b []byte) error {
	s := string(b)
	if len(s) >= 2 && s[0] == '"' && s[len(s)-1] == '"' {
		s = s[1 : len(s)-1]
	}
	n, err := strconv.ParseInt(s, 10, 64)
	if err != nil {
		return err
	}
	*e = eventID(n)
	return nil
}

func (s *Server) receiveEvent(w http.ResponseWriter, r *http.Request, c Claims) {
	receiver := r.PathValue("receiver")
	if !ReceiverKnown(receiver) {
		http.NotFound(w, r)
		return
	}
	var ev incomingEvent
	decodeErr := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxFormBody)).Decode(&ev)
	ev.ID = int64(ev.RawID)
	if decodeErr != nil || ev.ID <= 0 ||
		r.Header.Get("X-Dxos-Event-Id") != strconv.FormatInt(ev.ID, 10) || ev.Htx != c.Htx {
		messageVI(w, http.StatusBadRequest, "Sự kiện không hợp lệ hoặc không thuộc HTX này.")
		return
	}
	rule, ok := RuleFor(receiver, ev.Topic)
	if !ok {
		messageVI(w, http.StatusUnprocessableEntity, "Chủ đề "+ev.Topic+" không thuộc bên nhận này.")
		return
	}
	id, err := rule.DocumentID(ev.Payload)
	if err != nil || ev.Subject != rule.Subject(id) {
		messageVI(w, http.StatusUnprocessableEntity, "Chủ đề của sự kiện không khớp chứng từ.")
		return
	}
	seen, err := s.store.EventReceived(r.Context(), c.Htx, ev.ID)
	if err != nil {
		s.serverError(w, "event received", err)
		return
	}
	if seen {
		writeJSON(w, http.StatusOK, map[string]string{"status": "duplicate"})
		return
	}
	read, err := s.core.Read(r.Context(), c.Htx, rule.Provider, rule.Read, rule.Query(id))
	if err != nil {
		s.logf("read %s/%s for event %d: %v", rule.Provider, rule.Read, ev.ID, err)
		var failure *CoreError // a transport failure or a 5xx, 408 or 429 is tried again; any other answer will not change
		if !errors.As(err, &failure) || failure.Status >= 500 || failure.Status == http.StatusTooManyRequests || failure.Status == http.StatusRequestTimeout {
			messageVI(w, http.StatusServiceUnavailable, "Chưa đọc được số liệu chứng từ. Sẽ thử lại.")
			return
		}
		messageVI(w, http.StatusUnprocessableEntity, "Không đọc được chứng từ của sự kiện.")
		return
	}
	doc, err := rule.Parse(read, ev.Payload)
	if err != nil {
		s.logf("event %d: %v", ev.ID, err)
		messageVI(w, http.StatusUnprocessableEntity, "Chứng từ không đúng dạng sổ cái nhận.")
		return
	}
	effect, err := s.effectOf(r, c.Htx, rule, ev, doc)
	if err != nil {
		s.serverError(w, "event effect", err)
		return
	}
	applied, err := s.store.ApplyEvent(r.Context(), c.Htx, ev.ID, ev.Topic, effect)
	if err != nil {
		s.serverError(w, "apply event", err)
		return
	}
	status := "applied"
	if !applied {
		status = "duplicate"
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": status})
}

// effectOf says what the document does to the ledger: a posting, a parked document, a reversal, or nothing.
func (s *Server) effectOf(r *http.Request, htx string, rule Rule, ev incomingEvent, doc Document) (Effect, error) {
	if rule.VoidOf != "" {
		id, _ := rule.DocumentID(ev.Payload)
		return Effect{Void: &Void{SourceApp: rule.SourceApp, OriginalRef: fmt.Sprintf(rule.VoidOf, id), Ref: ev.Subject}}, nil
	}
	if doc.AmountVND == 0 {
		return Effect{}, nil
	}
	season := doc.SeasonCode
	if season == "" {
		var err error
		if season, err = s.store.SeasonOn(r.Context(), htx, doc.Day); err != nil {
			return Effect{}, err
		}
	}
	amount := rule.Sign * doc.AmountVND
	if doc.HouseholdID == "" {
		return Effect{Park: &Unassigned{SourceApp: rule.SourceApp, SourceRef: ev.Subject, Topic: ev.Topic, Kind: rule.Kind, AmountVND: amount, PostedOn: doc.Day, SeasonCode: season}}, nil
	}
	return Effect{Posting: &Posting{PostedOn: doc.Day, Scope: "INTERNAL", Kind: rule.Kind, HouseholdID: doc.HouseholdID, SeasonCode: season, AmountVND: amount,
		SourceApp: rule.SourceApp, SourceRef: ev.Subject, Note: "Tự ghi từ chứng từ " + ev.Subject, CreatedByName: "Tự động: " + rule.SourceApp}}, nil
}
