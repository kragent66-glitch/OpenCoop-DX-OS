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
	maxSuggestions    = 10
	stageWatchDays    = 2   // season-watch looks this many days ahead
	minActionLevelCm  = -40 // the guardrail of record_water_level
	maxActionLevelCm  = 30
	msgNoRequester    = "Bản nháp này không có người gửi hợp lệ, nên chưa ghi được số đo. Hãy ghi số đo trong ứng dụng."
	msgLevelOutBound  = "Mực nước ngoài khoảng −40 đến +30 cm so với mặt ruộng là bất thường với ống đo AWD; kiểm lại số và dấu."
	msgBadLevelBody   = "Thiếu hoặc sai mã thửa hoặc mực nước."
	msgBadStageBody   = "Thiếu hoặc sai mã thửa hoặc mốc thời vụ."
	notifyStageAction = "notify_stage_due"
)

// notifiableStages are the milestones a reminder can name (SOWING is the day the plot was sown: nothing to remind).
var notifiableStages = map[string]bool{"TILLERING": true, "PANICLE": true, "FLOWERING": true, "RIPENING": true, "HARVEST": true}

type suggestion struct {
	Action   string            `json:"action"`
	Payload  map[string]any    `json:"payload"`
	Labels   map[string]string `json:"labels"`
	ReasonVI string            `json:"reason_vi"`
	Subjects []string          `json:"subjects"`
}

// seasonWatch is the daily worker: the undone stages of active plots in open seasons planned in the next two days get a suggestion
// to tell the household and the office. At most 10, the earliest first.
func (s *Server) seasonWatch(w http.ResponseWriter, r *http.Request, c Claims) {
	due, err := s.store.DueStages(r.Context(), c.Htx, s.today(), stageWatchDays, maxSuggestions)
	if err != nil {
		s.serverError(w, "due stages", err)
		return
	}
	found := make([]suggestion, 0, len(due))
	for _, d := range due {
		found = append(found, suggestion{Action: notifyStageAction, Payload: map[string]any{"plot_code": d.PlotCode, "stage": d.Stage},
			Labels:   map[string]string{"planned_on": d.PlannedOn, "planned_on_vi": viDay(d.PlannedOn), "stage_vi": stageLabel(d.Stage)},
			ReasonVI: fmt.Sprintf("Thửa %s tới mốc %s ngày %s.", d.PlotCode, stageLabel(d.Stage), viDay(d.PlannedOn)), Subjects: []string{d.PlotCode + "/" + d.Stage}})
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

// checkPlotAWD answers the guardrail check plot_awd: the plot exists, is active, follows AWD and has no reading on the day. It only
// reads (no lock): the action checks again under the lock.
func (s *Server) checkPlotAWD(w http.ResponseWriter, r *http.Request, c Claims) {
	code := r.Form.Get("plot_code")
	no := func(reason string) { writeJSON(w, http.StatusOK, map[string]any{"ok": false, "reason_vi": reason}) }
	if !codePattern.MatchString(code) {
		no("Chưa có mã thửa ruộng hợp lệ.")
		return
	}
	day := s.checkDay(c)
	// The date window of the action: a draft dated outside it would be refused at approval, so the sender hears it now.
	if c.RequestedBy != nil && !inWindow(day, s.today(), measureBackDays) {
		_, msg := failure(&WindowError{"measured_on", addDays(s.today(), -measureBackDays), s.today()})
		no(msg)
		return
	}
	plot, found, err := s.store.Plot(r.Context(), c.Htx, code)
	if err != nil {
		s.serverError(w, "get plot", err)
		return
	}
	if !found {
		no("Không có thửa ruộng " + code + " trong HTX.")
		return
	}
	// A farmer's draft is held to the rule of the action: the plot must belong to the sender's household.
	if c.RequestedBy != nil && c.RequestedBy.Role == "farmer" && (plot.HouseholdUserID == "" || plot.HouseholdUserID != c.RequestedBy.Sub) {
		no((&NotYourPlotError{Plot: code}).Error())
		return
	}
	verdict, err := s.store.PlotAWD(r.Context(), c.Htx, code, day)
	if err != nil {
		s.serverError(w, "plot awd", err)
		return
	}
	if ok, reason := awdVerdict(plot, verdict.HasReading); !ok {
		no(reason)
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

// actionFailure answers a store error of an action: a rule of the reading is a 409 with the text the web shows on the proposal, a core
// failure stays 502.
func (s *Server) actionFailure(w http.ResponseWriter, what string, err error) {
	status, msg := failure(err)
	switch {
	case status == 0:
		s.serverError(w, what, err)
	case status == http.StatusBadGateway:
		messageVI(w, status, msg)
	default:
		messageVI(w, http.StatusConflict, msg)
	}
}

// recordWaterLevel runs after a person approved the draft of a farmer or of the office. The reading is written by AddReading, the same
// store method as the form: the plot lock, the owner scope, the unique key of the day and the audit entry inside the transaction. It
// is dated on the Vietnam day of the draft, belongs to the sender and is approved by the approver; a farmer sender needs their own plot.
// The photo of the proposal is not carried (the actor contract has no file).
func (s *Server) recordWaterLevel(w http.ResponseWriter, r *http.Request, c Claims) {
	if c.RequestedBy == nil {
		messageVI(w, http.StatusBadRequest, msgNoRequester)
		return
	}
	var body struct {
		PlotCode string `json:"plot_code"`
		LevelCm  any    `json:"level_cm"`
	}
	level, levelErr := int64(0), errors.New("level_cm is not a number")
	if decodeAction(r, &body) {
		if number, ok := body.LevelCm.(json.Number); ok {
			level, levelErr = number.Int64()
		}
	}
	if levelErr != nil || level < -50 || level > 50 || !codePattern.MatchString(body.PlotCode) {
		messageVI(w, http.StatusBadRequest, msgBadLevelBody)
		return
	}
	if level < minActionLevelCm || level > maxActionLevelCm {
		messageVI(w, http.StatusBadRequest, msgLevelOutBound)
		return
	}
	in := ReadingInput{PlotCode: body.PlotCode, MeasuredOn: s.checkDay(c), LevelCm: int(level), Source: "message",
		RecordedBySub: c.RequestedBy.Sub, RecordedByName: c.RequestedBy.Name, ApprovedBySub: c.Sub}
	if c.RequestedBy.Role == "farmer" {
		in.OwnerSub = c.RequestedBy.Sub // the rule is the sender's, not the approver's
	}
	who := Caller{Htx: c.Htx}
	reading, err := s.store.AddReading(r.Context(), c.Htx, in, s.today(), hook(func(ctx context.Context, w TxResult) error {
		x := w.Reading
		return s.core.RecordAudit(ctx, who, auditAWDRecorded, "plot:"+x.PlotCode,
			map[string]any{"plot_code": x.PlotCode, "measured_on": x.MeasuredOn, "level_cm": x.LevelCm, "photo_key": x.PhotoKey, "source": x.Source,
				"recorded_by_sub": x.RecordedBySub, "approved_by_sub": x.ApprovedBySub}) // ids, not names
	}))
	if err != nil {
		s.actionFailure(w, "record reading (action)", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"recorded": true, "plot_code": reading.PlotCode, "measured_on": reading.MeasuredOn})
}

// findStage is the undone stage of a plot in an open season (the first by planned day when two seasons are open).
func (s *Server) findStage(ctx context.Context, htx, plot, stage string) (Stage, bool, error) {
	seasons, err := s.store.Seasons(ctx, htx)
	if err != nil {
		return Stage{}, false, err
	}
	var best Stage
	for _, season := range seasons {
		if season.Status != "OPEN" {
			continue
		}
		_, _, stages, _, err := s.store.Season(ctx, htx, season.Code)
		if err != nil {
			return Stage{}, false, err
		}
		for _, x := range stages {
			if x.PlotCode == plot && x.Stage == stage && x.DoneOn == "" && (best.Stage == "" || x.PlannedOn < best.PlannedOn) {
				best = x
			}
		}
	}
	return best, best.Stage != "", nil
}

// notifyStageDue runs after a person approved the reminder: it tells the household first (when the plot's household has an account) and
// the office second. The office already knows (an officer or a manager approved this very proposal), the household is the only party the
// reminder informs, so a failure must never leave it untold behind a notice that went to the office.
func (s *Server) notifyStageDue(w http.ResponseWriter, r *http.Request, c Claims) {
	var body struct {
		PlotCode string `json:"plot_code"`
		Stage    string `json:"stage"`
	}
	if !decodeAction(r, &body) || !codePattern.MatchString(body.PlotCode) || !notifiableStages[body.Stage] {
		messageVI(w, http.StatusBadRequest, msgBadStageBody)
		return
	}
	plot, found, err := s.store.Plot(r.Context(), c.Htx, body.PlotCode)
	if err != nil {
		s.serverError(w, "get plot", err)
		return
	}
	if !found || !plot.Active {
		messageVI(w, http.StatusNotFound, "Không có thửa ruộng "+body.PlotCode+" đang hoạt động trong HTX.")
		return
	}
	stage, open, err := s.findStage(r.Context(), c.Htx, plot.Code, body.Stage)
	if err != nil {
		s.serverError(w, "find stage", err)
		return
	}
	if !open {
		messageVI(w, http.StatusConflict, "Mốc "+stageLabel(body.Stage)+" của thửa "+plot.Code+" đã làm hoặc không còn trong vụ đang mở, không cần nhắc.")
		return
	}
	title := "Thửa " + plot.Code + " tới mốc " + stageLabel(stage.Stage)
	text := fmt.Sprintf("Thửa %s (%s) tới mốc %s ngày %s theo lịch thời vụ vụ %s.", plot.Code, plot.Name, stageLabel(stage.Stage), viDay(stage.PlannedOn), stage.SeasonCode)
	who := Caller{Htx: c.Htx}
	var notes []Notification
	if plot.HouseholdUserID != "" {
		notes = append(notes, Notification{Users: []string{plot.HouseholdUserID}, Title: title, Body: text})
	}
	notes = append(notes, Notification{Roles: []string{"officer", "manager"}, Title: title, Body: text})
	for _, note := range notes {
		if err := s.core.Notify(r.Context(), who, note); err != nil {
			s.logf("notify: %v", err)
			messageVI(w, http.StatusFailedDependency, "Lõi chưa gửi được thông báo.")
			return
		}
	}
	// Every notice went out: season-watch stops suggesting this stage. A failure here only means one more suggestion tomorrow.
	if err := s.store.MarkStageReminded(r.Context(), c.Htx, stage.SeasonCode, plot.Code, stage.Stage, s.today()); err != nil {
		s.logf("mark reminded: %v", err)
	}
	writeJSON(w, http.StatusOK, map[string]any{"notified_household": plot.HouseholdUserID != ""})
}
