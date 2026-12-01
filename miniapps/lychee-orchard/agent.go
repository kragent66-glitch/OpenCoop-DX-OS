// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"time"
)

const (
	maxSuggestions     = 10
	maxActionLotKg     = 10000 // the guardrail of record_harvest_lot
	phiWatchAction     = "notify_phi_ending"
	msgNoRequester     = "Bản nháp này không có người gửi hợp lệ, nên chưa ghi được lô. Hãy ghi lô trong ứng dụng."
	msgLotOverBound    = "Một lô thu trên 10 tấn từ một khối vườn là bất thường; kiểm lại số kg."
	msgBadLotPayload   = "Thiếu hoặc sai mã khối hoặc số kg."
	msgBadBlockPayload = "Thiếu hoặc sai mã khối."
)

type suggestion struct {
	Action   string            `json:"action"`
	Payload  map[string]any    `json:"payload"`
	Labels   map[string]string `json:"labels"`
	ReasonVI string            `json:"reason_vi"`
	Subjects []string          `json:"subjects"`
}

// phiWatch is the daily worker: the blocks whose pre-harvest interval ends tomorrow and that have no lot dated tomorrow get a
// suggestion to tell the household and the office. At most 10, the first ones by block code.
func (s *Server) phiWatch(w http.ResponseWriter, r *http.Request, c Claims) {
	tomorrow := addDays(s.today(), 1)
	due, err := s.store.DueTomorrow(r.Context(), c.Htx, tomorrow, maxSuggestions)
	if err != nil {
		s.serverError(w, "due tomorrow", err)
		return
	}
	found := make([]suggestion, 0, len(due))
	for _, d := range due {
		found = append(found, suggestion{Action: phiWatchAction, Payload: map[string]any{"block_code": d.BlockCode}, Labels: map[string]string{"phi_until": d.Until, "phi_until_vi": viDay(d.Until)},
			ReasonVI: fmt.Sprintf("Khối %s hết thời gian cách ly ngày %s và chưa có lô thu cho ngày đó.", d.BlockCode, viDay(d.Until)), Subjects: []string{d.BlockCode}})
	}
	writeJSON(w, http.StatusOK, map[string]any{"suggestions": found})
}

// checkDay is the day a check or an action is judged on: the Vietnam day of Requested-At when the four Requested-By headers are
// valid (the draft was written that day), else today.
func (s *Server) checkDay(c Claims) string {
	if c.RequestedBy != nil {
		if at, err := time.Parse(time.RFC3339Nano, c.RequestedBy.At); err == nil {
			return vnDay(at)
		}
	}
	return s.today()
}

// checkPhiClear answers the guardrail check phi_clear: a block that does not exist, is stopped or is still inside its interval is not ok.
// It only reads (no lock): the action checks again under the lock.
func (s *Server) checkPhiClear(w http.ResponseWriter, r *http.Request, c Claims) {
	code := r.Form.Get("block_code")
	no := func(reason string) { writeJSON(w, http.StatusOK, map[string]any{"ok": false, "reason_vi": reason}) }
	if !blockCodePattern.MatchString(code) {
		no("Chưa có mã khối vườn hợp lệ.")
		return
	}
	day := s.checkDay(c)
	// The date window of the action: a draft dated outside it would be refused at approval, so the sender hears it now.
	if c.RequestedBy != nil && !inWindow(day, s.today(), harvestBackDays) {
		_, msg := failure(&WindowError{"harvested_on", addDays(s.today(), -harvestBackDays), s.today()})
		no(msg)
		return
	}
	block, found, err := s.store.Block(r.Context(), c.Htx, code)
	if err != nil {
		s.serverError(w, "get block", err)
		return
	}
	switch {
	case !found:
		no("Không có khối vườn " + code + " trong HTX.")
		return
	case !block.Active:
		no("Khối " + code + " đã ngừng hoạt động.")
		return
	// A farmer's draft is held to the rule of the action: the block must belong to the sender's household.
	case c.RequestedBy != nil && c.RequestedBy.Role == "farmer" && (block.HouseholdUserID == "" || block.HouseholdUserID != c.RequestedBy.Sub):
		no((&NotYourBlockError{Block: code}).Error())
		return
	}
	verdict, err := s.store.PhiClear(r.Context(), c.Htx, code, day)
	if err != nil {
		s.serverError(w, "phi clear", err)
		return
	}
	if !verdict.OK {
		no((&PhiBlockedError{Block: code, Until: verdict.Until, Product: verdict.Product}).text())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "reason_vi": ""})
}

// decodeAction reads a JSON body with no unknown field; numbers stay json.Number so a quoted "12" is refused.
func decodeAction(r *http.Request, into any) bool {
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	decoder.UseNumber()
	return decoder.Decode(into) == nil
}

// recordHarvestLot runs after a person approved the draft of a farmer or of the office. The lot is written by RecordLot, the
// same store method as the form: the block lock, the gate and the audit entry inside the transaction. The lot is dated on the
// Vietnam day of the draft, belongs to the sender and is approved by the approver; a farmer sender needs their own block.
func (s *Server) recordHarvestLot(w http.ResponseWriter, r *http.Request, c Claims) {
	if c.RequestedBy == nil {
		messageVI(w, http.StatusBadRequest, msgNoRequester)
		return
	}
	var body struct {
		BlockCode  string `json:"block_code"`
		QuantityKg any    `json:"quantity_kg"`
	}
	kg, kgErr := int64(0), errors.New("quantity_kg is not a number")
	if decodeAction(r, &body) {
		if number, ok := body.QuantityKg.(json.Number); ok {
			kg, kgErr = number.Int64()
		}
	}
	if kgErr != nil || kg < 1 || kg > 100000 || !blockCodePattern.MatchString(body.BlockCode) {
		messageVI(w, http.StatusBadRequest, msgBadLotPayload)
		return
	}
	if kg > maxActionLotKg {
		messageVI(w, http.StatusBadRequest, msgLotOverBound)
		return
	}
	in := LotInput{BlockCode: body.BlockCode, HarvestedOn: s.checkDay(c), QuantityKg: int(kg), Source: "message",
		RecordedBySub: c.RequestedBy.Sub, RecordedByName: c.RequestedBy.Name, ApprovedBySub: c.Sub}
	if c.RequestedBy.Role == "farmer" {
		in.OwnerSub = c.RequestedBy.Sub // the rule is the sender's, not the approver's
	}
	who := Caller{Htx: c.Htx}
	lot, err := s.store.RecordLot(r.Context(), c.Htx, in, s.today(), hook(func(ctx context.Context, w TxResult) error {
		return s.core.RecordAudit(ctx, who, auditHarvestLot, "lot:"+w.Lot.Code,
			map[string]any{"block_code": w.Lot.BlockCode, "harvested_on": w.Lot.HarvestedOn, "quantity_kg": w.Lot.QuantityKg, "source": w.Lot.Source,
				"recorded_by_sub": w.Lot.RecordedBySub, "approved_by_sub": w.Lot.ApprovedBySub}) // ids, not names
	}))
	if err != nil {
		status, msg := failure(err)
		switch {
		case status == 0:
			s.serverError(w, "record lot (action)", err)
		case status == http.StatusBadGateway:
			messageVI(w, status, msg)
		default:
			messageVI(w, http.StatusConflict, msg) // a rule of the lot: the proposal is marked failed with this text
		}
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"recorded": true, "lot_code": lot.Code, "harvested_on": lot.HarvestedOn})
}

// notifyPhiEnding runs after a person approved the reminder: it tells the office and, when the block's household has an account, the household.
func (s *Server) notifyPhiEnding(w http.ResponseWriter, r *http.Request, c Claims) {
	var body struct {
		BlockCode string `json:"block_code"`
	}
	if !decodeAction(r, &body) || !blockCodePattern.MatchString(body.BlockCode) {
		messageVI(w, http.StatusBadRequest, msgBadBlockPayload)
		return
	}
	block, found, err := s.store.Block(r.Context(), c.Htx, body.BlockCode)
	if err != nil {
		s.serverError(w, "get block", err)
		return
	}
	if !found || !block.Active {
		messageVI(w, http.StatusNotFound, "Không có khối vườn "+body.BlockCode+" đang hoạt động trong HTX.")
		return
	}
	verdict, err := s.store.PhiClear(r.Context(), c.Htx, block.Code, s.today())
	if err != nil {
		s.serverError(w, "phi clear", err)
		return
	}
	if verdict.OK {
		messageVI(w, http.StatusConflict, "Khối "+block.Code+" không còn trong thời gian cách ly, không cần nhắc.")
		return
	}
	title := "Khối " + block.Code + " sắp hết thời gian cách ly"
	text := fmt.Sprintf("Khối %s (%s) hết thời gian cách ly ngày %s (thuốc %s). Từ ngày đó mới được ghi lô thu hoạch.", block.Code, block.Name, viDay(verdict.Until), verdict.Product)
	who := Caller{Htx: c.Htx}
	// Two calls, the household first: the office already knows (an officer or a manager approved this very proposal), the household is
	// the only party the reminder informs, so a failure must never leave it untold behind a notice that went to the office.
	var notes []Notification
	if block.HouseholdUserID != "" {
		notes = append(notes, Notification{Users: []string{block.HouseholdUserID}, Title: title, Body: text})
	}
	notes = append(notes, Notification{Roles: []string{"officer", "manager"}, Title: title, Body: text})
	for _, note := range notes {
		if err := s.core.Notify(r.Context(), who, note); err != nil {
			s.logf("notify: %v", err)
			messageVI(w, http.StatusFailedDependency, "Lõi chưa gửi được thông báo.")
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"notified_household": block.HouseholdUserID != ""})
}
