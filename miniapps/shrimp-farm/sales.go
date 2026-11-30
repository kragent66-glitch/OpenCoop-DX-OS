// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"html/template"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// Selling (spec 2026-11-30, Q7): harvests announced ahead, joint lots offered to several buyers, quotes per size band,
// weigh tickets at the pond bank confirmed by the member and the buyer, and closing the joint lot into traceable lots.
// Gates: the Triple Red-Lock refuses a schedule, a weigh ticket and closing a lot while the pond is inside a drug
// withdrawal; the Dual-Confirm Gate refuses closing while a ticket lacks either side's confirmation.

const (
	schedulesShown   = 200
	rfqsShown        = 100
	maxScheduleAhead = 180 // days
	maxKgPerPond     = 1000000
	maxPrice         = 100000000 // dong per kg
	maxTitleChars    = 80
	maxBuyerChars    = 80
	maxPhoneChars    = 20
	maxIcePctX10     = 300 // 30 %
	lateNoticeDays   = 14  // the spec asks to announce a harvest two to three weeks ahead
)

var (
	kgPattern     = regexp.MustCompile(`^\d{1,7}([.,]\d{1,3})?$`)
	pctPattern    = regexp.MustCompile(`^\d{1,2}([.,]\d)?$`)
	pricePattern  = regexp.MustCompile(`^\d{1,3}([. ]?\d{3})*$`)
	tokenPattern  = regexp.MustCompile(`^[0-9a-f]{32}$`)
	scheduleState = map[string]string{"PLANNED": "Đã báo thu", "OFFERED": "Đang chào bán", "SOLD": "Đã bán", "CANCELLED": "Đã huỷ"}
	rfqState      = map[string]string{"OPEN": "Đang nhận báo giá", "AWARDED": "Đã chọn thương lái", "CLOSED": "Đã đóng lô"}
)

// parseGrams reads a weight in kg with up to three decimals ("520,5" or "520.5") as whole grams, without floats.
func parseGrams(value string) (int64, bool) {
	value = strings.TrimSpace(value)
	if !kgPattern.MatchString(value) {
		return 0, false
	}
	whole, frac, _ := strings.Cut(strings.ReplaceAll(value, ",", "."), ".")
	for len(frac) < 3 {
		frac += "0"
	}
	kg, _ := strconv.ParseInt(whole, 10, 64)
	g, _ := strconv.ParseInt(frac, 10, 64)
	return kg*1000 + g, true
}

// parsePctX10 reads a percentage with one decimal ("5" or "5,5") as tenths of a percent.
func parsePctX10(value string) (int, bool) {
	value = strings.TrimSpace(value)
	if value == "" {
		return 0, true
	}
	if !pctPattern.MatchString(value) {
		return 0, false
	}
	whole, frac, _ := strings.Cut(strings.ReplaceAll(value, ",", "."), ".")
	w, _ := strconv.Atoi(whole)
	f, _ := strconv.Atoi(frac + strings.Repeat("0", 1-len(frac)))
	return w*10 + f, true
}

// parsePrice reads whole dong, with or without dots or spaces between thousands ("185000", "185.000").
func parsePrice(value string) (int64, bool) {
	value = strings.TrimSpace(value)
	if !pricePattern.MatchString(value) {
		return 0, false
	}
	n, err := strconv.ParseInt(strings.NewReplacer(".", "", " ", "").Replace(value), 10, 64)
	return n, err == nil && n > 0 && n <= maxPrice
}

// netGrams takes the ice off, rounding half up: net = gross * (1000 - ice‰) / 1000.
func netGrams(gross int64, iceX10 int) int64 { return (gross*int64(1000-iceX10) + 500) / 1000 }

// amountVND is net weight times price per kg, rounded half up to the dong.
func amountVND(netG, pricePerKg int64) int64 { return (netG*pricePerKg + 500) / 1000 }

// kgText writes grams as kg with a decimal comma and dots between thousands: 1250500 is "1.250,5 kg".
func kgText(g int64) string {
	whole, frac := g/1000, g%1000
	out := grouped(whole)
	if frac != 0 {
		out += "," + strings.TrimRight(strconv.FormatInt(1000+frac, 10)[1:], "0")
	}
	return out + " kg"
}

func moneyText(v int64) string { return grouped(v) + " đ" }

func pctText(x10 int) string {
	if x10%10 == 0 {
		return strconv.Itoa(x10/10) + " %"
	}
	return strconv.Itoa(x10/10) + "," + strconv.Itoa(x10%10) + " %"
}

func newToken() (string, error) {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

// inWithdrawal reports whether the day is on or before the pond's last withdrawal day.
func inWithdrawal(p Pond, day time.Time) bool {
	return p.WithdrawalUntil != nil && !day.After(*p.WithdrawalUntil)
}

func redLockText(p Pond) string {
	return "Khoá đỏ: ao " + p.Code + " còn trong thời gian ngưng thuốc tới hết ngày " + p.WithdrawalUntil.Format("02/01/2006") + "."
}

// ---- harvest schedules ----

type ScheduleRow struct {
	Schedule HarvestSchedule
	State    string
	Late     bool // announced less than two weeks ahead
}

type SchedulesPage struct {
	Rows    []ScheduleRow
	Ponds   []Pond
	CanEdit bool
	Today   time.Time
}

func (s *Server) schedulesPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
	all, mine, err := s.ownPonds(r, c)
	notice := ""
	if errors.Is(err, errCoreDown) {
		notice, mine = "Chưa đọc được hộ nuôi từ lõi, nên chưa hiện được ao của bạn.", map[string]bool{}
	} else if err != nil {
		s.serverError(w, "own ponds", err)
		return
	}
	list, err := s.store.ListSchedules(r.Context(), c.Htx, schedulesShown)
	if err != nil {
		s.serverError(w, "list schedules", err)
		return
	}
	page := SchedulesPage{CanEdit: c.Has("manager") || c.Has("officer"), Today: vietnamDay(s.cfg.Now())}
	for _, sc := range list {
		if all || mine[sc.PondCode] {
			page.Rows = append(page.Rows, ScheduleRow{Schedule: sc, State: scheduleState[sc.Status]})
		}
	}
	if page.CanEdit {
		ponds, err := s.store.ListPonds(r.Context(), c.Htx)
		if err != nil {
			s.serverError(w, "list ponds", err)
			return
		}
		for _, p := range ponds {
			if p.Active {
				page.Ponds = append(page.Ponds, p)
			}
		}
	}
	s.render(w, r, status, "schedules", "Lịch thu hoạch", errMsg, notice, page)
}

func (s *Server) listSchedules(w http.ResponseWriter, r *http.Request, c Claims) {
	s.schedulesPage(w, r, c, http.StatusOK, "")
}

func (s *Server) addSchedule(w http.ResponseWriter, r *http.Request, c Claims) {
	bad := func(status int, msg string) { s.schedulesPage(w, r, c, status, msg) }
	sc := HarvestSchedule{PondCode: r.Form.Get("pond_code"), CreatedByName: c.Name}
	planned, okPlanned := parseDay(r.Form.Get("planned_on"))
	grams, okGrams := parseGrams(r.Form.Get("expected_kg"))
	size, sizeErr := strconv.Atoi(strings.TrimSpace(r.Form.Get("expected_size")))
	today := vietnamDay(s.cfg.Now())
	switch {
	case !ValidPondCode(sc.PondCode):
		bad(http.StatusUnprocessableEntity, "Chọn ao sẽ thu.")
		return
	case !okPlanned || planned.Before(today) || planned.After(today.AddDate(0, 0, maxScheduleAhead)):
		bad(http.StatusUnprocessableEntity, "Ngày thu dự kiến phải từ hôm nay tới 180 ngày tới.")
		return
	case !okGrams || grams <= 0 || grams > maxKgPerPond*1000:
		bad(http.StatusUnprocessableEntity, "Sản lượng dự kiến là số kg lớn hơn 0, tối đa 3 chữ số thập phân.")
		return
	case sizeErr != nil || size < 1 || size > 1000:
		bad(http.StatusUnprocessableEntity, "Cỡ dự kiến là số nguyên từ 1 đến 1000 con mỗi kg.")
		return
	}
	sc.PlannedOn, sc.ExpectedG, sc.ExpectedSize = planned, grams, size
	pond, found, err := s.store.GetPond(r.Context(), c.Htx, sc.PondCode)
	if err != nil {
		s.serverError(w, "get pond", err)
		return
	}
	if !found || !pond.Active {
		bad(http.StatusUnprocessableEntity, "Chọn ao sẽ thu.")
		return
	}
	// Triple Red-Lock, the point of scheduling: a harvest may not fall inside the withdrawal.
	if inWithdrawal(pond, planned) {
		bad(http.StatusConflict, redLockText(pond)+" Chọn ngày thu sau ngày đó.")
		return
	}
	if _, err := s.store.CreateSchedule(r.Context(), c.Htx, sc); err != nil {
		s.serverError(w, "create schedule", err)
		return
	}
	s.redirect(w, r, "/harvest-schedules")
}

func (s *Server) cancelSchedule(w http.ResponseWriter, r *http.Request, c Claims) {
	id := r.PathValue("id")
	if !uuidPattern.MatchString(id) {
		http.NotFound(w, r)
		return
	}
	done, err := s.store.CancelSchedule(r.Context(), c.Htx, id)
	if err != nil {
		s.serverError(w, "cancel schedule", err)
		return
	}
	if !done {
		s.schedulesPage(w, r, c, http.StatusConflict, "Chỉ huỷ được lịch đã báo thu mà chưa đem chào bán.")
		return
	}
	s.redirect(w, r, "/harvest-schedules")
}

// ---- joint lots ----

type RFQRow struct {
	RFQ   LotRFQ
	State string
}

type LotsPage struct {
	Rows      []RFQRow
	Schedules []HarvestSchedule // the PLANNED ones, for a new lot
	CanEdit   bool
	Today     time.Time
}

// lotVisible: the office sees every lot; a farmer the lots that hold one of their ponds.
func lotVisible(all bool, mine map[string]bool, items []HarvestSchedule) bool {
	if all {
		return true
	}
	for _, it := range items {
		if mine[it.PondCode] {
			return true
		}
	}
	return false
}

func (s *Server) lotsPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
	ctx := r.Context()
	all, mine, err := s.ownPonds(r, c)
	notice := ""
	if errors.Is(err, errCoreDown) {
		notice, mine = "Chưa đọc được hộ nuôi từ lõi, nên chưa hiện được lô có ao của bạn.", map[string]bool{}
	} else if err != nil {
		s.serverError(w, "own ponds", err)
		return
	}
	rfqs, err := s.store.ListRFQs(ctx, c.Htx, rfqsShown)
	if err != nil {
		s.serverError(w, "list lots", err)
		return
	}
	page := LotsPage{CanEdit: c.Has("manager") || c.Has("officer"), Today: vietnamDay(s.cfg.Now())}
	for _, rfq := range rfqs {
		if !all {
			_, items, _, err := s.store.GetRFQ(ctx, c.Htx, rfq.ID)
			if err != nil {
				s.serverError(w, "get lot", err)
				return
			}
			if !lotVisible(all, mine, items) {
				continue
			}
		}
		page.Rows = append(page.Rows, RFQRow{RFQ: rfq, State: rfqState[rfq.Status]})
	}
	if page.CanEdit {
		schedules, err := s.store.ListSchedules(ctx, c.Htx, schedulesShown)
		if err != nil {
			s.serverError(w, "list schedules", err)
			return
		}
		for _, sc := range schedules {
			if sc.Status == "PLANNED" {
				page.Schedules = append(page.Schedules, sc)
			}
		}
	}
	s.render(w, r, status, "lots", "Bán chung", errMsg, notice, page)
}

func (s *Server) listLots(w http.ResponseWriter, r *http.Request, c Claims) {
	s.lotsPage(w, r, c, http.StatusOK, "")
}

func (s *Server) addLot(w http.ResponseWriter, r *http.Request, c Claims) {
	bad := func(status int, msg string) { s.lotsPage(w, r, c, status, msg) }
	rfq := LotRFQ{Title: strings.TrimSpace(r.Form.Get("title")), CreatedByName: c.Name}
	harvestOn, ok := parseDay(r.Form.Get("harvest_on"))
	ids := r.Form["schedule_id"]
	switch {
	case rfq.Title == "" || utf8.RuneCountInString(rfq.Title) > maxTitleChars:
		bad(http.StatusUnprocessableEntity, "Tên lô gồm 1 đến 80 ký tự.")
		return
	case !ok || harvestOn.Before(vietnamDay(s.cfg.Now())):
		bad(http.StatusUnprocessableEntity, "Ngày thu của lô phải từ hôm nay trở đi.")
		return
	case len(ids) == 0 || len(ids) > 50:
		bad(http.StatusUnprocessableEntity, "Chọn từ 1 đến 50 lịch thu để gom thành lô.")
		return
	}
	for _, id := range ids {
		if !uuidPattern.MatchString(id) {
			bad(http.StatusUnprocessableEntity, "Lịch thu đã chọn không hợp lệ.")
			return
		}
	}
	rfq.HarvestOn = harvestOn
	id, err := s.store.CreateRFQ(r.Context(), c.Htx, rfq, ids)
	var locked *redLockError
	if errors.As(err, &locked) { // Triple Red-Lock, the point of offering: a drug was written after the schedule
		bad(http.StatusConflict, redLockText(Pond{Code: locked.Pond, WithdrawalUntil: &locked.Until})+" Chưa được chào bán vào ngày thu của lô.")
		return
	}
	if errors.Is(err, errScheduleTaken) {
		bad(http.StatusConflict, "Một lịch thu đã chọn không còn ở trạng thái đã báo thu (đã chào bán ở lô khác hoặc đã huỷ).")
		return
	}
	if err != nil {
		s.serverError(w, "create lot", err)
		return
	}
	s.redirect(w, r, "/lots/"+id)
}

// BuyerOffer gathers one buyer's prices of a lot.
type BuyerOffer struct {
	Buyer  string
	Phone  string
	Quotes []BuyerQuote
}

type TicketRow struct {
	Ticket        WeighTicket
	CanConfirm    bool // the caller may confirm the member's side
	BuyerLink     bool // the office sees the way to the buyer's QR code
	BothConfirmed bool
}

type LotPage struct {
	RFQ          LotRFQ
	State        string
	Items        []HarvestSchedule
	Offers       []BuyerOffer
	Tickets      []TicketRow
	CanEdit      bool
	TotalNetG    int64
	TotalVND     int64
	ReadyToClose bool
}

func (s *Server) lotOf(w http.ResponseWriter, r *http.Request, c Claims) (LotRFQ, []HarvestSchedule, bool) {
	id := r.PathValue("id")
	if !uuidPattern.MatchString(id) {
		http.NotFound(w, r)
		return LotRFQ{}, nil, false
	}
	rfq, items, found, err := s.store.GetRFQ(r.Context(), c.Htx, id)
	if err != nil {
		s.serverError(w, "get lot", err)
		return LotRFQ{}, nil, false
	}
	if !found {
		http.NotFound(w, r)
		return LotRFQ{}, nil, false
	}
	return rfq, items, true
}

func (s *Server) lotPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg, notice string) {
	ctx := r.Context()
	rfq, items, ok := s.lotOf(w, r, c)
	if !ok {
		return
	}
	all, mine, err := s.ownPonds(r, c)
	if err != nil && !errors.Is(err, errCoreDown) {
		s.serverError(w, "own ponds", err)
		return
	}
	if !lotVisible(all, mine, items) {
		http.NotFound(w, r)
		return
	}
	quotes, err := s.store.ListQuotes(ctx, c.Htx, rfq.ID)
	if err != nil {
		s.serverError(w, "list quotes", err)
		return
	}
	tickets, err := s.store.ListTickets(ctx, c.Htx, rfq.ID)
	if err != nil {
		s.serverError(w, "list tickets", err)
		return
	}
	page := LotPage{RFQ: rfq, State: rfqState[rfq.Status], Items: items, CanEdit: c.Has("manager") || c.Has("officer")}
	byBuyer := map[string]*BuyerOffer{}
	for _, q := range quotes {
		o := byBuyer[q.BuyerName]
		if o == nil {
			o = &BuyerOffer{Buyer: q.BuyerName, Phone: q.BuyerPhone}
			byBuyer[q.BuyerName] = o
		}
		o.Quotes = append(o.Quotes, q)
	}
	for _, o := range byBuyer {
		page.Offers = append(page.Offers, *o)
	}
	sort.Slice(page.Offers, func(i, j int) bool { return page.Offers[i].Buyer < page.Offers[j].Buyer })
	ready := 0
	for _, t := range tickets {
		if !all && !mine[t.PondCode] {
			continue // a farmer sees the tickets of their own ponds only
		}
		row := TicketRow{Ticket: t, BothConfirmed: t.MemberConfirmedAt != nil && t.BuyerConfirmedAt != nil}
		if t.Status != "OPEN" {
			page.Tickets = append(page.Tickets, row)
			continue
		}
		row.CanConfirm = t.MemberConfirmedAt == nil && (all || mine[t.PondCode])
		row.BuyerLink = page.CanEdit && t.BuyerConfirmedAt == nil
		page.TotalNetG += t.NetG
		page.TotalVND += t.AmountVND
		if row.BothConfirmed {
			ready++
		}
		page.Tickets = append(page.Tickets, row)
	}
	page.ReadyToClose = rfq.Status == "AWARDED" && ready > 0
	s.render(w, r, status, "lot", "Lô "+rfq.Title, errMsg, notice, page)
}

func (s *Server) showLot(w http.ResponseWriter, r *http.Request, c Claims) {
	s.lotPage(w, r, c, http.StatusOK, "", "")
}

func (s *Server) addQuote(w http.ResponseWriter, r *http.Request, c Claims) {
	rfq, _, ok := s.lotOf(w, r, c)
	if !ok {
		return
	}
	bad := func(status int, msg string) { s.lotPage(w, r, c, status, msg, "") }
	if rfq.Status != "OPEN" {
		bad(http.StatusConflict, "Lô đã chọn thương lái, không nhận thêm báo giá.")
		return
	}
	q := BuyerQuote{RfqID: rfq.ID, BuyerName: strings.TrimSpace(r.Form.Get("buyer_name")), BuyerPhone: strings.TrimSpace(r.Form.Get("buyer_phone")), CreatedByName: c.Name}
	from, errFrom := strconv.Atoi(strings.TrimSpace(r.Form.Get("size_from")))
	to, errTo := strconv.Atoi(strings.TrimSpace(r.Form.Get("size_to")))
	price, okPrice := parsePrice(r.Form.Get("price"))
	switch {
	case q.BuyerName == "" || utf8.RuneCountInString(q.BuyerName) > maxBuyerChars:
		bad(http.StatusUnprocessableEntity, "Tên thương lái gồm 1 đến 80 ký tự.")
		return
	case utf8.RuneCountInString(q.BuyerPhone) > maxPhoneChars:
		bad(http.StatusUnprocessableEntity, "Số điện thoại tối đa 20 ký tự.")
		return
	case errFrom != nil || errTo != nil || from < 1 || to < from || to > 1000:
		bad(http.StatusUnprocessableEntity, "Khoảng cỡ là hai số nguyên con mỗi kg, từ 1 đến 1000, số đầu không lớn hơn số sau.")
		return
	case !okPrice:
		bad(http.StatusUnprocessableEntity, "Giá là số đồng mỗi kg, lớn hơn 0.")
		return
	}
	q.SizeFrom, q.SizeTo, q.PriceVNDPerKg = from, to, price
	quotes, err := s.store.ListQuotes(r.Context(), c.Htx, rfq.ID)
	if err != nil {
		s.serverError(w, "list quotes", err)
		return
	}
	for _, other := range quotes {
		if other.BuyerName == q.BuyerName && other.SizeFrom <= q.SizeTo && q.SizeFrom <= other.SizeTo {
			bad(http.StatusConflict, "Thương lái này đã có giá cho một khoảng cỡ trùng ("+strconv.Itoa(other.SizeFrom)+" đến "+strconv.Itoa(other.SizeTo)+" con/kg).")
			return
		}
	}
	if err := s.store.AddQuote(r.Context(), c.Htx, q); err != nil {
		s.serverError(w, "add quote", err)
		return
	}
	s.redirect(w, r, "/lots/"+rfq.ID)
}

func (s *Server) awardLot(w http.ResponseWriter, r *http.Request, c Claims) {
	rfq, _, ok := s.lotOf(w, r, c)
	if !ok {
		return
	}
	buyer := r.Form.Get("buyer_name")
	quotes, err := s.store.ListQuotes(r.Context(), c.Htx, rfq.ID)
	if err != nil {
		s.serverError(w, "list quotes", err)
		return
	}
	known := false
	for _, q := range quotes {
		known = known || q.BuyerName == buyer
	}
	if !known {
		s.lotPage(w, r, c, http.StatusUnprocessableEntity, "Chọn một thương lái đã báo giá cho lô.", "")
		return
	}
	done, err := s.store.AwardRFQ(r.Context(), c.Htx, rfq.ID, buyer)
	if err != nil {
		s.serverError(w, "award lot", err)
		return
	}
	if !done {
		s.lotPage(w, r, c, http.StatusConflict, "Lô đã chọn thương lái rồi.", "")
		return
	}
	s.redirect(w, r, "/lots/"+rfq.ID)
}

// priceFor is the awarded buyer's price for a size, from the band that holds it.
func priceFor(quotes []BuyerQuote, buyer string, size int) (int64, bool) {
	for _, q := range quotes {
		if q.BuyerName == buyer && q.SizeFrom <= size && size <= q.SizeTo {
			return q.PriceVNDPerKg, true
		}
	}
	return 0, false
}

// addTicket records one weighing of an awarded lot; the price comes from the awarded buyer's quote for the counted size.
func (s *Server) addTicket(w http.ResponseWriter, r *http.Request, c Claims) {
	ctx := r.Context()
	rfq, items, ok := s.lotOf(w, r, c)
	if !ok {
		return
	}
	bad := func(status int, msg string) { s.lotPage(w, r, c, status, msg, "") }
	if rfq.Status != "AWARDED" {
		bad(http.StatusConflict, "Chỉ cân cho lô đã chọn thương lái và chưa đóng.")
		return
	}
	pondCode := r.Form.Get("pond_code")
	gross, okGross := parseGrams(r.Form.Get("gross_kg"))
	ice, okIce := parsePctX10(r.Form.Get("ice_pct"))
	size, sizeErr := strconv.Atoi(strings.TrimSpace(r.Form.Get("size_per_kg")))
	inLot := false
	for _, it := range items {
		inLot = inLot || it.PondCode == pondCode
	}
	switch {
	case !inLot:
		bad(http.StatusUnprocessableEntity, "Chọn một ao của lô.")
		return
	case !okGross || gross <= 0 || gross > maxKgPerPond*1000:
		bad(http.StatusUnprocessableEntity, "Cân tổng là số kg lớn hơn 0, tối đa 3 chữ số thập phân.")
		return
	case !okIce || ice > maxIcePctX10:
		bad(http.StatusUnprocessableEntity, "Phần trăm trừ băng đá từ 0 đến 30, tối đa một chữ số thập phân.")
		return
	case sizeErr != nil || size < 1 || size > 1000:
		bad(http.StatusUnprocessableEntity, "Cỡ đếm được là số nguyên từ 1 đến 1000 con mỗi kg.")
		return
	}
	pond, found, err := s.store.GetPond(ctx, c.Htx, pondCode)
	if err != nil {
		s.serverError(w, "get pond", err)
		return
	}
	if !found {
		bad(http.StatusUnprocessableEntity, "Chọn một ao của lô.")
		return
	}
	// Triple Red-Lock, the point of weighing.
	if inWithdrawal(pond, vietnamDay(s.cfg.Now())) {
		bad(http.StatusConflict, redLockText(pond)+" Chưa được cân bán.")
		return
	}
	quotes, err := s.store.ListQuotes(ctx, c.Htx, rfq.ID)
	if err != nil {
		s.serverError(w, "list quotes", err)
		return
	}
	price, ok := priceFor(quotes, rfq.AwardedBuyer, size)
	if !ok {
		bad(http.StatusUnprocessableEntity, "Thương lái "+rfq.AwardedBuyer+" chưa báo giá cho cỡ "+strconv.Itoa(size)+" con/kg. Thêm giá trước khi cân.")
		return
	}
	token, err := newToken()
	if err != nil {
		s.serverError(w, "ticket token", err)
		return
	}
	t := WeighTicket{RfqID: rfq.ID, PondCode: pondCode, GrossG: gross, IcePctX10: ice, NetG: netGrams(gross, ice), SizePerKg: size,
		PriceVNDPerKg: price, BuyerName: rfq.AwardedBuyer, BuyerToken: token, WeighedByName: c.Name}
	t.AmountVND = amountVND(t.NetG, price)
	if t.NetG <= 0 || t.AmountVND <= 0 {
		bad(http.StatusUnprocessableEntity, "Khối lượng sau khi trừ băng đá quá nhỏ.")
		return
	}
	if _, err := s.store.AddTicket(ctx, c.Htx, t); err != nil {
		s.serverError(w, "add ticket", err)
		return
	}
	s.redirect(w, r, "/lots/"+rfq.ID)
}

func (s *Server) ticketOf(w http.ResponseWriter, r *http.Request, c Claims, rfq LotRFQ) (WeighTicket, bool) {
	id := r.PathValue("tid")
	if !uuidPattern.MatchString(id) {
		http.NotFound(w, r)
		return WeighTicket{}, false
	}
	t, found, err := s.store.GetTicket(r.Context(), c.Htx, id)
	if err != nil {
		s.serverError(w, "get ticket", err)
		return WeighTicket{}, false
	}
	if !found || t.RfqID != rfq.ID {
		http.NotFound(w, r)
		return WeighTicket{}, false
	}
	return t, true
}

// confirmTicket is the member's side: the farmer of the pond's household, or the office on the member's behalf.
func (s *Server) confirmTicket(w http.ResponseWriter, r *http.Request, c Claims) {
	rfq, _, ok := s.lotOf(w, r, c)
	if !ok {
		return
	}
	t, ok := s.ticketOf(w, r, c, rfq)
	if !ok {
		return
	}
	pond, _, err := s.store.GetPond(r.Context(), c.Htx, t.PondCode)
	if err != nil {
		s.serverError(w, "get pond", err)
		return
	}
	can, err := s.writablePond(r, c, pond)
	if errors.Is(err, errCoreDown) {
		s.lotPage(w, r, c, http.StatusBadGateway, "Chưa đọc được hộ nuôi từ lõi, nên chưa xác nhận được. Thử lại sau.", "")
		return
	}
	if !can {
		s.forbidden(w)
		return
	}
	done, err := s.store.ConfirmMember(r.Context(), c.Htx, t.ID, c.Name, !c.Has("farmer"), s.cfg.Now())
	if err != nil {
		s.serverError(w, "confirm ticket", err)
		return
	}
	if !done {
		s.lotPage(w, r, c, http.StatusConflict, "Phiếu cân này đã được xác nhận hoặc đã huỷ.", "")
		return
	}
	s.redirect(w, r, "/lots/"+rfq.ID)
}

// TicketQRPage shows the buyer's address of one ticket as a QR code, large enough to scan at the pond bank.
type TicketQRPage struct {
	Ticket WeighTicket
	Link   string
	QR     template.HTML
}

func (s *Server) ticketQR(w http.ResponseWriter, r *http.Request, c Claims) {
	rfq, _, ok := s.lotOf(w, r, c)
	if !ok {
		return
	}
	t, ok := s.ticketOf(w, r, c, rfq)
	if !ok {
		return
	}
	if t.Status != "OPEN" {
		http.NotFound(w, r)
		return
	}
	page := TicketQRPage{Ticket: t, Link: appPrefix + "/public/" + c.Htx + "/ticket/" + t.BuyerToken}
	if s.cfg.PublicBaseURL != "" {
		if svg, err := QRCodeSVG(s.cfg.PublicBaseURL + page.Link); err == nil {
			page.QR = template.HTML(svg) // drawn from our own address: no user text inside
		}
	}
	s.render(w, r, http.StatusOK, "ticket_qr", "Mã QR phiếu cân", "", "", page)
}

func (s *Server) voidTicket(w http.ResponseWriter, r *http.Request, c Claims) {
	rfq, _, ok := s.lotOf(w, r, c)
	if !ok {
		return
	}
	t, ok := s.ticketOf(w, r, c, rfq)
	if !ok {
		return
	}
	done, err := s.store.VoidTicket(r.Context(), c.Htx, t.ID)
	if err != nil {
		s.serverError(w, "void ticket", err)
		return
	}
	if !done {
		s.lotPage(w, r, c, http.StatusConflict, "Phiếu đã được cả hai bên xác nhận thì không huỷ được.", "")
		return
	}
	s.redirect(w, r, "/lots/"+rfq.ID)
}

// closeLot is the last step: every live ticket confirmed by both sides (Dual-Confirm Gate), no pond inside a
// withdrawal (Triple Red-Lock), then one traceable lot per pond, recorded in the audit chain, and the joint lot closed.
func (s *Server) closeLot(w http.ResponseWriter, r *http.Request, c Claims) {
	ctx := r.Context()
	rfq, _, ok := s.lotOf(w, r, c)
	if !ok {
		return
	}
	bad := func(status int, msg string) { s.lotPage(w, r, c, status, msg, "") }
	if rfq.Status != "AWARDED" {
		bad(http.StatusConflict, "Chỉ đóng được lô đã chọn thương lái và chưa đóng.")
		return
	}
	tickets, err := s.store.ListTickets(ctx, c.Htx, rfq.ID)
	if err != nil {
		s.serverError(w, "list tickets", err)
		return
	}
	type pondSum struct{ netG, sizeWeighted int64 }
	sums := map[string]*pondSum{}
	var order []string
	for _, t := range tickets {
		if t.Status != "OPEN" {
			continue
		}
		if t.MemberConfirmedAt == nil || t.BuyerConfirmedAt == nil {
			bad(http.StatusConflict, "Xác nhận kép: phiếu cân của ao "+t.PondCode+" ("+kgText(t.NetG)+") chưa được cả xã viên và thương lái xác nhận.")
			return
		}
		if sums[t.PondCode] == nil {
			sums[t.PondCode] = &pondSum{}
			order = append(order, t.PondCode)
		}
		sums[t.PondCode].netG += t.NetG
		sums[t.PondCode].sizeWeighted += t.NetG * int64(t.SizePerKg)
	}
	if len(order) == 0 {
		bad(http.StatusConflict, "Lô chưa có phiếu cân nào.")
		return
	}
	today := vietnamDay(s.cfg.Now())
	harvestedOn := rfq.HarvestOn
	if harvestedOn.After(today) {
		harvestedOn = today
	}
	for _, code := range order {
		pond, _, err := s.store.GetPond(ctx, c.Htx, code)
		if err != nil {
			s.serverError(w, "get pond", err)
			return
		}
		// Triple Red-Lock, the point of closing: neither today nor the day the lot is dated may be inside the withdrawal.
		if inWithdrawal(pond, harvestedOn) || inWithdrawal(pond, today) {
			bad(http.StatusConflict, redLockText(pond)+" Chưa được đóng lô bán.")
			return
		}
	}
	for _, code := range order {
		done, err := s.store.HasRFQHarvest(ctx, c.Htx, rfq.ID, code)
		if err != nil {
			s.serverError(w, "rfq harvest", err)
			return
		}
		if done {
			continue // made by an earlier attempt that stopped half way
		}
		sum := sums[code]
		size := int((sum.sizeWeighted + sum.netG/2) / sum.netG)
		_, err = recordHarvest(ctx, s.store, s.core, userCaller(r), c.Htx,
			Harvest{PondCode: code, HarvestedOn: harvestedOn, WeightKg: float64(sum.netG) / 1000, SizePerKg: size, RfqID: rfq.ID})
		var failure *auditFailure
		if errors.As(err, &failure) {
			s.logf("lot of %s not saved, the audit event failed: %v", code, failure.err)
			bad(http.StatusBadGateway, "Chưa ghi được vào chuỗi kiểm toán, lô chưa đóng. Bấm đóng lô lại sau; các ao đã có lô sẽ không bị tạo lần nữa.")
			return
		}
		if err != nil {
			s.serverError(w, "create harvest", err)
			return
		}
	}
	if _, err := s.store.CloseRFQ(ctx, c.Htx, rfq.ID, today); err != nil {
		s.serverError(w, "close lot", err)
		return
	}
	s.redirect(w, r, "/lots/"+rfq.ID)
}

// ---- the buyer's side, without an account ----

type BuyerTicketPage struct {
	Ticket WeighTicket
	Htx    string
	Done   bool
}

// buyerTicket shows a weigh ticket to the buyer who holds its address, and takes their confirmation. The address is
// the only key (128 random bits); the page names no member.
func (s *Server) buyerTicket(w http.ResponseWriter, r *http.Request) {
	htx, token := r.PathValue("htx"), r.PathValue("token")
	if !htxPattern.MatchString(htx) || !tokenPattern.MatchString(token) {
		http.NotFound(w, r)
		return
	}
	t, found, err := s.store.GetTicketByToken(r.Context(), htx, token)
	if err != nil {
		s.serverError(w, "get ticket", err)
		return
	}
	if !found || t.Status != "OPEN" {
		http.NotFound(w, r)
		return
	}
	if r.Method == http.MethodPost {
		if _, err := s.store.ConfirmBuyer(r.Context(), htx, token, s.cfg.Now()); err != nil {
			s.serverError(w, "confirm buyer", err)
			return
		}
		http.Redirect(w, r, appPrefix+"/public/"+htx+"/ticket/"+token, http.StatusSeeOther)
		return
	}
	s.render(w, r, http.StatusOK, "buyer_ticket", "Phiếu cân", "", "", BuyerTicketPage{Ticket: t, Htx: htx, Done: t.BuyerConfirmedAt != nil})
}
