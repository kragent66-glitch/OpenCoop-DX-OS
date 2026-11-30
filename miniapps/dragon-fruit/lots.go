// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"errors"
	"fmt"
	"html/template"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	openTicketsShown = 300
	batchesShown     = 50
	lotsShown        = 50
	maxBoxSpecChars  = 60
	maxReasonChars   = 200
	maxBoxes         = 1000000
	maxPackBackDays  = 7
	auditOpLot       = "EXPORT_LOT_CREATED"
	auditOpBatch     = "PACKING_BATCH_CREATED"
	lotSubject       = "lot:"
	batchSubject     = "batch:"
)

// auditFailure marks the error of the audit call, so the page can tell it from a database error.
type auditFailure struct{ err error }

func (e *auditFailure) Error() string { return "the audit event could not be written" }
func (e *auditFailure) Unwrap() error { return e.err }

// LotsPage is the data of the packing page: the tickets not packed yet, the batches and the lots.
type LotsPage struct {
	Today      string
	Open       []Ticket
	Facilities []Facility
	Markets    []Market
	Batches    []Batch
	Lots       []ExportLot
	Threshold  float64
	ColdRooms  []ColdRoom // the active cold rooms a lot can be stored in
	Htx        string
}

func (s *Server) lotsPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string, blocked bool) {
	ctx := r.Context()
	page := LotsPage{Today: s.today().Format(dateLayout), Htx: c.Htx}
	var err error
	if page.Open, err = s.store.OpenTickets(ctx, c.Htx, openTicketsShown); err != nil {
		s.serverError(w, "open tickets", err)
		return
	}
	if page.Facilities, err = s.store.ListFacilities(ctx, c.Htx); err != nil {
		s.serverError(w, "list facilities", err)
		return
	}
	if page.Markets, err = s.store.ListMarkets(ctx, c.Htx); err != nil {
		s.serverError(w, "list markets", err)
		return
	}
	if page.Batches, err = s.store.ListBatches(ctx, c.Htx, batchesShown); err != nil {
		s.serverError(w, "list batches", err)
		return
	}
	if page.Lots, err = s.store.ListLots(ctx, c.Htx, lotsShown); err != nil {
		s.serverError(w, "list lots", err)
		return
	}
	settings, err := s.store.GetSettings(ctx, c.Htx)
	if err != nil {
		s.serverError(w, "settings", err)
		return
	}
	page.Threshold = settings.ShrinkageThresholdPct
	rooms, err := s.store.ListColdRooms(ctx, c.Htx)
	if err != nil {
		s.serverError(w, "list cold rooms", err)
		return
	}
	for _, room := range rooms {
		if room.Active {
			page.ColdRooms = append(page.ColdRooms, room)
		}
	}
	s.renderView(w, r, status, "lots", View{Title: "Đóng gói và lô xuất", Error: errMsg, Blocked: blocked, Data: page})
}

func (s *Server) listLots(w http.ResponseWriter, r *http.Request, c Claims) {
	s.lotsPage(w, r, c, http.StatusOK, "", false)
}

// createBatch packs tickets of one market into boxes. The market segregation and mass-balance gates run inside the
// store's transaction, on the tickets as they are locked there; a shrinkage above the threshold is saved only with a
// reason, and then tells the managers.
func (s *Server) createBatch(w http.ResponseWriter, r *http.Request, c Claims) {
	ctx := r.Context()
	market := r.Form.Get("market_code")
	packed, packedOK := parseDay(r.Form.Get("packed_on"))
	kgOut, kgErr := strconv.ParseFloat(strings.TrimSpace(r.Form.Get("kg_out")), 64)
	boxes, boxesErr := strconv.Atoi(strings.TrimSpace(r.Form.Get("box_count")))
	boxSpec, reason := strings.TrimSpace(r.Form.Get("box_spec")), strings.TrimSpace(r.Form.Get("shrinkage_reason"))
	ids := r.Form["ticket"]
	today := s.today()
	problem := ""
	switch {
	case !marketPattern.MatchString(market):
		problem = "Chọn thị trường của mẻ."
	case !packedOK || packed.After(today) || packed.Before(today.AddDate(0, 0, -maxPackBackDays)):
		problem = "Ngày đóng gói là hôm nay hoặc trong 7 ngày trước."
	case kgErr != nil || math.IsNaN(kgOut) || kgOut <= 0:
		problem = "Khối lượng thành phẩm là số kg lớn hơn 0."
	case boxesErr != nil || boxes < 1 || boxes > maxBoxes:
		problem = "Số thùng là số nguyên từ 1 trở lên."
	case utf8.RuneCountInString(boxSpec) > maxBoxSpecChars || utf8.RuneCountInString(reason) > maxReasonChars:
		problem = "Quy cách thùng tối đa 60 ký tự, lý do hao hụt tối đa 200 ký tự."
	case len(ids) == 0:
		problem = "Chọn ít nhất một phiếu cân cho mẻ đóng gói."
	}
	for _, id := range ids {
		if !uuidPattern.MatchString(id) {
			problem = "Phiếu cân không hợp lệ."
		}
	}
	facilityID := ""
	if code := r.Form.Get("facility_code"); problem == "" && code != "" {
		facility, found, err := s.store.GetFacility(ctx, c.Htx, code)
		if err != nil {
			s.serverError(w, "get facility", err)
			return
		}
		if !found {
			problem = "Chọn một cơ sở đóng gói có trong danh mục của HTX."
		}
		facilityID = facility.ID
	}
	if problem != "" {
		s.lotsPage(w, r, c, http.StatusUnprocessableEntity, problem, false)
		return
	}
	alert := false
	batch, err := s.store.CreateBatch(ctx, c.Htx, ids, func(tickets []Ticket, packedNow map[string]bool, settings Settings) (Batch, error) {
		if gate := CheckSegregation(market, tickets, packedNow); gate != nil {
			return Batch{}, gate
		}
		kgIn := 0.0
		for _, t := range tickets {
			kgIn += t.WeightKg
		}
		pct, over, gate := MassBalance(kgIn, kgOut, settings.ShrinkageThresholdPct, reason)
		if gate != nil {
			return Batch{}, gate
		}
		alert = over
		return Batch{FacilityID: facilityID, Market: market, PackedOn: packed, KgIn: kgIn, KgOut: kgOut, BoxCount: boxes, BoxSpec: boxSpec,
			ShrinkagePct: pct, ShrinkageReason: reason, CreatedBySub: c.Sub}, nil
	})
	var gate *GateError
	switch {
	case errors.As(err, &gate):
		s.lotsPage(w, r, c, gate.Status, gate.Message, true)
		return
	case errors.Is(err, errNotFound):
		s.lotsPage(w, r, c, http.StatusUnprocessableEntity, "Có phiếu cân không thuộc HTX.", false)
		return
	case errors.Is(err, errTicketPacked):
		s.lotsPage(w, r, c, http.StatusConflict, "Có phiếu vừa được đưa vào một mẻ khác.", true)
		return
	case err != nil:
		s.serverError(w, "create batch", err)
		return
	}
	s.recordBatch(ctx, c, batch)
	if alert {
		s.alertShrinkage(ctx, c, batch)
	}
	s.redirect(w, r, "/intake/lots")
}

// recordBatch writes the batch into the audit chain. The batch is already saved, and a missing event is logged, not
// fatal: the lot, which is what ships, is the record that is never saved without its event.
func (s *Server) recordBatch(ctx context.Context, c Claims, b Batch) {
	details := map[string]any{"market": b.Market, "packed_on": b.PackedOn.Format(dateLayout), "kg_in": b.KgIn, "kg_out": b.KgOut,
		"shrinkage_pct": b.ShrinkagePct, "tickets": b.TicketCount}
	if err := s.core.RecordAudit(ctx, Caller{Htx: c.Htx}, auditOpBatch, batchSubject+b.ID, details); err != nil {
		s.logf("audit of batch %s: %v", b.ID, err)
	}
}

// alertShrinkage tells the managers of a shrinkage above the threshold (spec, section 3.4).
func (s *Server) alertShrinkage(ctx context.Context, c Claims, b Batch) {
	note := Notification{
		Roles: []string{"manager"},
		Title: "Hao hụt đóng gói vượt ngưỡng",
		Body: fmt.Sprintf("Mẻ đóng gói ngày %s cho thị trường %s hao hụt %.2f%% (%s kg vào, %s kg ra). Lý do: %s",
			b.PackedOn.Format("02/01/2006"), b.Market, b.ShrinkagePct, number(b.KgIn), number(b.KgOut), b.ShrinkageReason),
	}
	if err := s.core.Notify(ctx, Caller{Htx: c.Htx}, note); err != nil {
		s.logf("shrinkage alert: %v", err)
	}
}

// createLot makes the lot of a batch behind the PUC & PHC gate, numbers it, and writes EXPORT_LOT_CREATED into the
// core's audit chain inside the same transaction: a lot never exists without its event.
func (s *Server) createLot(w http.ResponseWriter, r *http.Request, c Claims) {
	batchID := r.Form.Get("batch_id")
	coldRoom := strings.TrimSpace(r.Form.Get("cold_room_code"))
	if !uuidPattern.MatchString(batchID) || (coldRoom != "" && !ValidCode(coldRoom)) {
		s.lotsPage(w, r, c, http.StatusUnprocessableEntity, "Chọn một mẻ đóng gói; mã kho lạnh gồm chữ, số, \"-\" hoặc \"_\".", false)
		return
	}
	if coldRoom != "" {
		room, found, err := s.store.GetColdRoom(r.Context(), c.Htx, coldRoom)
		if err != nil {
			s.serverError(w, "get cold room", err)
			return
		}
		if !found || !room.Active {
			s.lotsPage(w, r, c, http.StatusUnprocessableEntity, "Chọn một kho lạnh đang dùng của HTX.", false)
			return
		}
	}
	token, err := newQRToken()
	if err != nil {
		s.serverError(w, "qr token", err)
		return
	}
	now := s.cfg.Now()
	exportOn := vietnamDay(now)
	lot := ExportLot{BatchID: batchID, ColdRoomCode: coldRoom, QRToken: token, CreatedBySub: c.Sub, CreatedAt: now}
	_, err = s.store.CreateLot(r.Context(), c.Htx, lot, func(facts LotFacts) error {
		if facts.Lotted {
			return &GateError{Status: http.StatusConflict, Reason: "lotted", Message: "Mẻ này đã có lô xuất."}
		}
		if gate := CheckExportCodes(facts, exportOn); gate != nil {
			return gate
		}
		return nil
	}, func(saved ExportLot) error {
		details := map[string]any{ // no person and no price: the chain is shown on a public page
			"market": saved.Market, "packed_on": saved.PackedOn.Format(dateLayout), "kg_out": saved.KgOut,
			"puc_codes": saved.PUCCodes, "phc_code": saved.PHCCode, "cold_room_code": saved.ColdRoomCode,
		}
		if err := s.core.RecordAudit(r.Context(), Caller{Htx: c.Htx}, auditOpLot, lotSubject+saved.LotCode, details); err != nil {
			return &auditFailure{err}
		}
		return nil
	})
	var gate *GateError
	var failure *auditFailure
	switch {
	case errors.As(err, &gate):
		s.lotsPage(w, r, c, gate.Status, gate.Message, true)
		return
	case errors.As(err, &failure):
		s.logf("lot not saved, the audit event failed: %v", failure.err)
		s.lotsPage(w, r, c, http.StatusBadGateway, "Chưa ghi được vào chuỗi kiểm toán nên chưa tạo lô nào. Hãy thử lại sau.", false)
		return
	case errors.Is(err, errNotFound):
		http.NotFound(w, r)
		return
	case err != nil:
		s.serverError(w, "create lot", err)
		return
	}
	s.redirect(w, r, "/intake/lots")
}

// LabelPage is the data of the printed label of a lot.
type LabelPage struct {
	Lot      ExportLot
	QR       template.HTML
	TraceURL string
	Printed  time.Time
}

// label is the printable label of a lot: its code, market, codes, weight and boxes, and the QR code of its public page.
func (s *Server) label(w http.ResponseWriter, r *http.Request, c Claims) {
	code := r.PathValue("code")
	if !lotCodePattern.MatchString(code) {
		http.NotFound(w, r)
		return
	}
	lot, found, err := s.store.GetLot(r.Context(), c.Htx, code)
	if err != nil {
		s.serverError(w, "get lot", err)
		return
	}
	if !found {
		http.NotFound(w, r)
		return
	}
	page := LabelPage{Lot: lot, Printed: s.today()}
	if address := TraceURL(s.cfg.PublicBaseURL, c.Htx, lot.QRToken); address != "" {
		if svg, err := QRCodeSVG(address); err == nil {
			page.QR, page.TraceURL = template.HTML(svg), address // #nosec: the SVG is drawn here from booleans, no input text is in it
		}
	}
	s.render(w, r, http.StatusOK, "label", "Tem lô "+lot.LotCode, "", "", page)
}
