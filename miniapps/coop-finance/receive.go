// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
)

// The events coop-finance receives through the core (spec 2026-12-02, sections 4 and 7). The core's relay has already checked the
// outbox secret and read the event again by id; this side checks the token, the headers and the body once more, asks the app that
// sent the event for the amount (an event carries none), and writes the event id with its effect in one transaction, so an event
// delivered twice changes nothing the second time.
//
//   - dragon-fruit lighting.advanced: electricity the cooperative advanced for a household becomes an advance.
//   - coop-ledger settlement.issued: what the settlement paid of the household's debt becomes a repayment of kind SETTLEMENT_OFFSET.
//     It sends no loan.repaid: the ledger wrote its own offset posting in the settlement's transaction.
//
// An answer other than 2xx is the outbox's cue: 502 is a failure to try again, 4xx is permanent. A source that is gone (404) or a
// household without a contract is acknowledged, since waiting would never change it.

const (
	topicLightingAdvanced = "app.dragon-fruit.lighting.advanced"
	topicSettlementIssued = "app.coop-ledger.settlement.issued"
	maxEventBody          = 16 << 10
	auditOpOffset         = "LOAN_OFFSET"
)

var refPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`) // a lighting log id or a settlement id

// outboxRow is the canonical row the relay sends: {id, occurred_at, htx_code, topic, subject, payload}.
type outboxRow struct {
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

// readEvent decodes the body and checks it against the headers of the relay and the token's cooperative.
func (s *Server) readEvent(w http.ResponseWriter, r *http.Request, c Claims, topic string) (outboxRow, bool) {
	var row outboxRow
	decodeErr := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxEventBody)).Decode(&row)
	row.ID = int64(row.RawID)
	if decodeErr != nil || row.ID <= 0 {
		http.Error(w, "Sự kiện không hợp lệ", http.StatusBadRequest)
		return row, false
	}
	if strconv.FormatInt(row.ID, 10) != c.EventID || row.Htx != c.Htx || row.Topic != topic {
		http.Error(w, "Sự kiện không khớp tiêu đề", http.StatusBadRequest)
		return row, false
	}
	return row, true
}

func notFound(err error) bool {
	var failure *CoreError
	return errors.As(err, &failure) && failure.Status == http.StatusNotFound
}

// ack answers 2xx: the event is handled, or there is nothing it could ever do.
func (s *Server) ack(w http.ResponseWriter, applied bool, note string) {
	writeJSON(w, http.StatusOK, map[string]any{"applied": applied, "note": note})
}

func payloadRef(row outboxRow, key string) (string, bool) {
	value, _ := row.Payload[key].(string)
	return value, refPattern.MatchString(value)
}

// validMoney: a positive whole amount below the cap every other amount of the app is held to.
func validMoney(v int64) bool { return v > 0 && v <= maxMoney }

func (s *Server) receiveLighting(w http.ResponseWriter, r *http.Request, c Claims) {
	row, ok := s.readEvent(w, r, c, topicLightingAdvanced)
	if !ok {
		return
	}
	if seen, err := s.store.Received(r.Context(), c.Htx, row.ID); err != nil {
		s.serverError(w, "check received event", err)
		return
	} else if seen {
		s.ack(w, false, "duplicate")
		return
	}
	effect, note := EventEffect{}, "ignored"
	if id, valid := payloadRef(row, "lighting_id"); valid {
		var cost struct {
			HouseholdID   string `json:"household_id"`
			StartedOn     string `json:"started_on"`
			CostVND       int64  `json:"cost_vnd"`
			AdvancedByHtx bool   `json:"advanced_by_htx"`
		}
		err := s.core.Read(r.Context(), Caller{Htx: c.Htx}, "dragon-fruit", "lighting-cost", url.Values{"lighting_id": {id}}, &cost)
		started, dateOK := parseDay(cost.StartedOn)
		switch {
		case notFound(err):
			note = "source missing"
			s.logf("WARNING event %d acknowledged without an advance: lighting log %s is gone", row.ID, id)
		case err != nil:
			s.logf("lighting cost read failed: %v", err)
			http.Error(w, "Chưa đọc được chi phí điện từ dragon-fruit", http.StatusBadGateway)
			return
		case !cost.AdvancedByHtx:
			note = "not advanced by the cooperative"
		case cost.HouseholdID == "":
			s.logf("WARNING event %d acknowledged without an advance: lighting log %s has no household", row.ID, id)
		case !dateOK:
			s.logf("WARNING event %d acknowledged without an advance: lighting log %s has no valid date", row.ID, id)
		case !validMoney(cost.CostVND):
			s.logf("WARNING event %d acknowledged without an advance: lighting log %s has an invalid amount", row.ID, id)
		default:
			effect.Advance = &Advance{LightingID: id, HouseholdID: cost.HouseholdID, AmountVND: cost.CostVND, AdvancedOn: started}
			note = "advance written"
		}
	} else {
		s.logf("WARNING event %d acknowledged without an advance: no usable lighting_id", row.ID)
	}
	applied, err := s.store.ReceiveEvent(r.Context(), c.Htx, row.ID, row.Topic, effect, nil)
	if err != nil {
		s.serverError(w, "receive lighting event", err)
		return
	}
	s.ack(w, applied, note)
}

func (s *Server) receiveSettlement(w http.ResponseWriter, r *http.Request, c Claims) {
	row, ok := s.readEvent(w, r, c, topicSettlementIssued)
	if !ok {
		return
	}
	if seen, err := s.store.Received(r.Context(), c.Htx, row.ID); err != nil {
		s.serverError(w, "check received event", err)
		return
	} else if seen {
		s.ack(w, false, "duplicate")
		return
	}
	effect, note := EventEffect{}, "ignored"
	if id, valid := payloadRef(row, "settlement_id"); valid {
		var offset struct {
			SettlementID string `json:"settlement_id"`
			HouseholdID  string `json:"household_id"`
			SeasonCode   string `json:"season_code"`
			PrincipalVND int64  `json:"principal_vnd"`
			InterestVND  int64  `json:"interest_vnd"`
			AdvancesVND  int64  `json:"advances_vnd"`
			IssuedOn     string `json:"issued_on"`
			AsOf         string `json:"as_of"` // the day the ledger computed the interest; older ledgers send none
		}
		err := s.core.Read(r.Context(), Caller{Htx: c.Htx}, "coop-ledger", "settlement-offset", url.Values{"settlement_id": {id}}, &offset)
		issued, dateOK := parseDay(offset.IssuedOn)
		if asOf, ok := parseDay(offset.AsOf); ok {
			issued, dateOK = asOf, true
		}
		parts := []int64{offset.PrincipalVND, offset.InterestVND, offset.AdvancesVND}
		inRange := true
		for _, p := range parts {
			inRange = inRange && p >= 0 && p <= maxMoney
		}
		switch {
		case notFound(err):
			note = "source missing"
		case err != nil:
			s.logf("settlement offset read failed: %v", err)
			http.Error(w, "Chưa đọc được bù trừ quyết toán từ coop-ledger", http.StatusBadGateway)
			return
		case !inRange:
			s.logf("WARNING event %d acknowledged without an offset: settlement %s has a negative or oversized part", row.ID, id)
		case !dateOK || offset.HouseholdID == "" || !seasonPattern.MatchString(offset.SeasonCode):
			s.logf("WARNING event %d acknowledged without an offset: settlement %s has no valid household, season or date", row.ID, id)
		default:
			effect.Offset = &SettlementOffset{SettlementID: id, HouseholdID: offset.HouseholdID, SeasonCode: offset.SeasonCode, IssuedOn: issued,
				Offset: Offset{PrincipalVND: offset.PrincipalVND, InterestVND: offset.InterestVND, AdvancesVND: offset.AdvancesVND}}
			note = "offset written"
		}
	}
	applied, err := s.store.ReceiveEvent(r.Context(), c.Htx, row.ID, row.Topic, effect, func(rep Repayment, asked Offset) error {
		subject := "loan:" + rep.ContractID
		if rep.ContractID == "" {
			subject = "household:" + rep.HouseholdID
		}
		return s.core.RecordAudit(r.Context(), Caller{Htx: c.Htx}, auditOpOffset, subject,
			map[string]any{"repayment_id": rep.ID, "source_ref": rep.SourceRef, "asked_vnd": asked.Total(), "applied_vnd": rep.AmountVND,
				"shortfall_vnd": asked.Total() - rep.AmountVND, "principal_vnd": rep.PrincipalVND, "interest_vnd": rep.InterestVND,
				"advances_vnd": rep.AdvancesVND, "paid_on": rep.PaidOn.Format(dateLayout)})
	})
	if err != nil {
		s.logf("settlement event %d not applied: %v", row.ID, err)
		http.Error(w, "Chưa ghi được bù trừ quyết toán, sẽ thử lại", http.StatusBadGateway)
		return
	}
	s.ack(w, applied, note)
}
