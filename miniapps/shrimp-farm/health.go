// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// Pond health (spec 2026-11-30, Q4 to Q6): the drug catalogue, the pond log, disease reports and canal advisories.
// Gates: a pond with an OPEN disease report may not let water out (Biosecurity Gate); a pond still inside a drug
// withdrawal may not close a lot (one point of the Triple Red-Lock; the other two come with the harvest schedule and
// the weigh tickets).

const (
	maxDrugName        = 120
	maxIngredientChars = 120
	maxWithdrawalDays  = 365
	maxDoseChars       = 80
	maxEventNoteChars  = 300
	eventsShown        = 200
	maxEventBackDays   = 7 // a line is written at most a week after the event
	maxSymptomsChars   = 500
	maxSuspectedChars  = 120
	maxIncidentPhotos  = 3
	maxIncidentBody    = maxIncidentPhotos*maxCertFileBytes + 64<<10
	incidentsShown     = 100
	maxAdvisoryChars   = 300
	maxSourceChars     = 120
	advisoriesShown    = 20
)

var (
	eventKinds = []Option{{EventLime, "Bón vôi"}, {EventProbiotic, "Chế phẩm sinh học"}, {EventWaterIn, "Lấy nước vào ao"},
		{EventWaterOut, "Xả nước ra kênh"}, {EventDrug, "Dùng thuốc, hoá chất"}, {EventOther, "Việc khác"}}
	eventLabels = map[string]string{EventDrug: "Dùng thuốc", EventLime: "Bón vôi", EventProbiotic: "Chế phẩm sinh học",
		EventWaterIn: "Lấy nước", EventWaterOut: "Xả nước", EventOther: "Việc khác"}
	photoTypes = map[string]string{"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}
)

// writablePond says whether the caller may write for the pond: the manager and the officer for any pond, a farmer only
// for a pond of their own household (read through Hasura with the farmer's token, which shows only that household).
func (s *Server) writablePond(r *http.Request, c Claims, pond Pond) (bool, error) {
	if c.Has("manager") || c.Has("officer") {
		return true, nil
	}
	if pond.HouseholdID == "" {
		return false, nil
	}
	list, known := s.households(r, c)
	if !known {
		return false, errCoreDown
	}
	return householdName(list, pond.HouseholdID) != "", nil
}

var errCoreDown = errors.New("the core did not answer the households query")

// ownPonds: all is true for the office, which sees every pond; otherwise ponds holds the codes of the farmer's ponds.
func (s *Server) ownPonds(r *http.Request, c Claims) (all bool, ponds map[string]bool, err error) {
	if c.Has("manager") || c.Has("officer") {
		return true, nil, nil
	}
	list, known := s.households(r, c)
	if !known {
		return false, nil, errCoreDown
	}
	mine := map[string]bool{}
	for _, h := range list {
		mine[h.ID] = true
	}
	everyPond, err := s.store.ListPonds(r.Context(), c.Htx)
	if err != nil {
		return false, nil, err
	}
	ponds = map[string]bool{}
	for _, p := range everyPond {
		if p.HouseholdID != "" && mine[p.HouseholdID] {
			ponds[p.Code] = true
		}
	}
	return false, ponds, nil
}

// ---- drug catalogue ----

type DrugsPage struct {
	Drugs      []Drug
	CanApprove bool
}

func (s *Server) drugsPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
	drugs, err := s.store.ListDrugs(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "list drugs", err)
		return
	}
	s.render(w, r, status, "drugs", "Danh mục thuốc", errMsg, "", DrugsPage{Drugs: drugs, CanApprove: c.Has("manager")})
}

func (s *Server) listDrugs(w http.ResponseWriter, r *http.Request, c Claims) {
	s.drugsPage(w, r, c, http.StatusOK, "")
}

// saveDrug adds or changes a drug. As for hatcheries, only the manager approves; an officer's save keeps the approval.
func (s *Server) saveDrug(w http.ResponseWriter, r *http.Request, c Claims) {
	d := Drug{Code: r.Form.Get("code"), Name: strings.TrimSpace(r.Form.Get("name")), ActiveIngredient: strings.TrimSpace(r.Form.Get("active_ingredient"))}
	days, daysErr := strconv.Atoi(strings.TrimSpace(r.Form.Get("withdrawal_days")))
	bad := func(msg string) { s.drugsPage(w, r, c, http.StatusUnprocessableEntity, msg) }
	switch {
	case !ValidPondCode(d.Code):
		bad(`Mã thuốc gồm chữ, số, "-" hoặc "_", bắt đầu bằng chữ hoặc số, tối đa 40 ký tự.`)
		return
	case d.Name == "" || utf8.RuneCountInString(d.Name) > maxDrugName:
		bad("Tên thuốc gồm 1 đến 120 ký tự.")
		return
	case utf8.RuneCountInString(d.ActiveIngredient) > maxIngredientChars:
		bad("Hoạt chất tối đa 120 ký tự.")
		return
	case daysErr != nil || days < 0 || days > maxWithdrawalDays:
		bad("Thời gian ngưng thuốc là số ngày nguyên từ 0 đến 365.")
		return
	}
	d.WithdrawalDays = days
	before, existed, err := s.store.GetDrug(r.Context(), c.Htx, d.Code)
	if err != nil {
		s.serverError(w, "get drug", err)
		return
	}
	if c.Has("manager") {
		d.Approved = r.Form.Get("approved") == "on"
	} else if existed {
		d.Approved = before.Approved
	}
	if err := s.store.SaveDrug(r.Context(), c.Htx, d); err != nil {
		s.serverError(w, "save drug", err)
		return
	}
	s.redirect(w, r, "/drugs")
}

// ---- pond log ----

type EventRow struct {
	Event     PondEvent
	KindLabel string
	DrugName  string
}

type PondLogPage struct {
	Rows       []EventRow
	Ponds      []Pond // the ponds the caller may write for
	Drugs      []Drug // the approved ones
	Kinds      []Option
	Pond       string // the pond filter, "" for every pond
	Today      time.Time
	Correcting *EventRow // the line the form corrects, when one was chosen
}

func (s *Server) pondLogPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
	ctx := r.Context()
	filter := r.Form.Get("pond")
	if filter != "" && !ValidPondCode(filter) {
		filter = ""
	}
	all, mine, err := s.ownPonds(r, c)
	notice := ""
	if errors.Is(err, errCoreDown) {
		notice, mine = "Chưa đọc được hộ nuôi từ lõi, nên chưa hiện được ao của bạn.", map[string]bool{}
	} else if err != nil {
		s.serverError(w, "own ponds", err)
		return
	}
	events, err := s.store.ListPondEvents(ctx, c.Htx, filter, eventsShown)
	if err != nil {
		s.serverError(w, "list pond events", err)
		return
	}
	drugs, err := s.store.ListDrugs(ctx, c.Htx)
	if err != nil {
		s.serverError(w, "list drugs", err)
		return
	}
	names := map[string]string{}
	page := PondLogPage{Kinds: eventKinds, Pond: filter, Today: vietnamDay(s.cfg.Now())}
	for _, d := range drugs {
		names[d.Code] = d.Name
		if d.Approved {
			page.Drugs = append(page.Drugs, d)
		}
	}
	for _, e := range events {
		if all || mine[e.PondCode] {
			page.Rows = append(page.Rows, EventRow{Event: e, KindLabel: eventLabels[e.Kind], DrugName: names[e.DrugCode]})
		}
	}
	if id := r.Form.Get("corrects"); uuidPattern.MatchString(id) {
		e, found, err := s.store.GetPondEvent(ctx, c.Htx, id)
		if err != nil {
			s.serverError(w, "get pond event", err)
			return
		}
		if found && !e.Corrected && (all || mine[e.PondCode]) {
			page.Correcting = &EventRow{Event: e, KindLabel: eventLabels[e.Kind], DrugName: names[e.DrugCode]}
		}
	}
	ponds, err := s.store.ListPonds(ctx, c.Htx)
	if err != nil {
		s.serverError(w, "list ponds", err)
		return
	}
	for _, p := range ponds {
		if p.Active && (all || mine[p.Code]) {
			page.Ponds = append(page.Ponds, p)
		}
	}
	s.render(w, r, status, "pondlog", "Nhật ký ao", errMsg, notice, page)
}

func (s *Server) listPondLog(w http.ResponseWriter, r *http.Request, c Claims) {
	s.pondLogPage(w, r, c, http.StatusOK, "")
}

// addPondEvent writes one line of the pond log, or a correction of an earlier line ("corrects").
func (s *Server) addPondEvent(w http.ResponseWriter, r *http.Request, c Claims) {
	ctx := r.Context()
	bad := func(status int, msg string) { s.pondLogPage(w, r, c, status, msg) }
	e := PondEvent{
		PondCode: r.Form.Get("pond_code"), Kind: r.Form.Get("kind"), DrugCode: r.Form.Get("drug_code"),
		Dose: strings.TrimSpace(r.Form.Get("dose")), Note: strings.TrimSpace(r.Form.Get("note")), CorrectsID: r.Form.Get("corrects"),
		RecordedBySub: c.Sub, RecordedByName: c.Name,
	}
	on, okOn := parseDay(r.Form.Get("event_on"))
	today := vietnamDay(s.cfg.Now())
	switch {
	case !okOn || on.After(today) || on.Before(today.AddDate(0, 0, -maxEventBackDays)):
		bad(http.StatusUnprocessableEntity, "Ngày ghi phải từ 7 ngày trước tới hôm nay.")
		return
	case eventLabels[e.Kind] == "":
		bad(http.StatusUnprocessableEntity, "Chọn loại việc.")
		return
	case utf8.RuneCountInString(e.Dose) > maxDoseChars || utf8.RuneCountInString(e.Note) > maxEventNoteChars:
		bad(http.StatusUnprocessableEntity, "Liều lượng tối đa 80 ký tự, ghi chú tối đa 300 ký tự.")
		return
	case e.CorrectsID != "" && !uuidPattern.MatchString(e.CorrectsID):
		http.NotFound(w, r)
		return
	}
	e.EventOn = on
	if e.CorrectsID != "" {
		original, found, err := s.store.GetPondEvent(ctx, c.Htx, e.CorrectsID)
		if err != nil {
			s.serverError(w, "get pond event", err)
			return
		}
		if !found {
			http.NotFound(w, r)
			return
		}
		if original.Corrected {
			bad(http.StatusConflict, msgAlreadyCorrected)
			return
		}
		e.PondCode = original.PondCode // a correction stays on the pond of the line it corrects
	}
	if !ValidPondCode(e.PondCode) {
		bad(http.StatusUnprocessableEntity, "Chọn một ao đang nuôi của HTX.")
		return
	}
	pond, found, err := s.store.GetPond(ctx, c.Htx, e.PondCode)
	if err != nil {
		s.serverError(w, "get pond", err)
		return
	}
	if !found || !pond.Active {
		bad(http.StatusUnprocessableEntity, "Chọn một ao đang nuôi của HTX.")
		return
	}
	ok, err := s.writablePond(r, c, pond)
	if errors.Is(err, errCoreDown) {
		bad(http.StatusBadGateway, "Chưa đọc được hộ nuôi từ lõi, nên chưa ghi được. Thử lại sau.")
		return
	}
	if !ok {
		s.forbidden(w)
		return
	}
	e.OnBehalf = !c.Has("farmer") && pond.HouseholdID != "" // the office wrote it for the pond's household
	if e.Kind == EventDrug {
		drug, found, err := s.store.GetDrug(ctx, c.Htx, e.DrugCode)
		if err != nil {
			s.serverError(w, "get drug", err)
			return
		}
		if !ValidPondCode(e.DrugCode) || !found || !drug.Approved {
			bad(http.StatusUnprocessableEntity, "Chỉ ghi thuốc có trong danh mục đã duyệt của HTX.")
			return
		}
		e.WithdrawalDays = drug.WithdrawalDays
	} else {
		e.DrugCode = ""
	}
	// Biosecurity Gate: a pond with an open disease report keeps its water.
	if e.Kind == EventWaterOut && pond.DiseaseLock {
		bad(http.StatusConflict, "Ao đang có báo bệnh chưa đóng, không được xả nước ra kênh. Xử lý nước trong ao trước.")
		return
	}
	if e.Kind == EventWaterIn && pond.CanalCode != "" {
		canal, found, err := s.store.GetCanal(ctx, c.Htx, pond.CanalCode)
		if err != nil {
			s.serverError(w, "get canal", err)
			return
		}
		if found && canal.IntakeStatus == IntakeBlocked {
			bad(http.StatusConflict, "Tuyến kênh "+canal.Code+" đang chặn lấy nước do có dịch trên tuyến.")
			return
		}
	}
	if err := s.store.AddPondEvent(ctx, c.Htx, e); errors.Is(err, errAlreadyCorrected) {
		bad(http.StatusConflict, msgAlreadyCorrected)
		return
	} else if err != nil {
		s.serverError(w, "add pond event", err)
		return
	}
	s.redirect(w, r, "/pond-log")
}

// ---- disease reports ----

type IncidentRow struct {
	Incident Incident
	Photos   []int // the indexes of the photos, for their links
	Open     bool
}

type IncidentsPage struct {
	Rows    []IncidentRow
	Ponds   []Pond
	CanEdit bool
	Today   time.Time
}

func (s *Server) incidentsPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg, notice string) {
	all, mine, err := s.ownPonds(r, c)
	if errors.Is(err, errCoreDown) {
		notice, mine = "Chưa đọc được hộ nuôi từ lõi, nên chưa hiện được ao của bạn.", map[string]bool{}
	} else if err != nil {
		s.serverError(w, "own ponds", err)
		return
	}
	incidents, err := s.store.ListIncidents(r.Context(), c.Htx, incidentsShown)
	if err != nil {
		s.serverError(w, "list incidents", err)
		return
	}
	page := IncidentsPage{CanEdit: c.Has("manager") || c.Has("officer"), Today: vietnamDay(s.cfg.Now())}
	// A farmer sees only the reports of their own ponds: the warning to the other households of the canal is anonymous.
	for _, inc := range incidents {
		if all || mine[inc.PondCode] {
			row := IncidentRow{Incident: inc, Open: inc.Status == "OPEN"}
			for i := range inc.PhotoKeys {
				row.Photos = append(row.Photos, i+1)
			}
			page.Rows = append(page.Rows, row)
		}
	}
	ponds, err := s.store.ListPonds(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "list ponds", err)
		return
	}
	for _, p := range ponds {
		if p.Active && (all || mine[p.Code]) {
			page.Ponds = append(page.Ponds, p)
		}
	}
	s.render(w, r, status, "incidents", "Báo bệnh", errMsg, notice, page)
}

func (s *Server) listIncidents(w http.ResponseWriter, r *http.Request, c Claims) {
	s.incidentsPage(w, r, c, http.StatusOK, "", "")
}

// readPhotos reads up to three photos of the form; their type is decided from their bytes.
func readPhotos(r *http.Request) ([][]byte, []string, string) {
	var contents [][]byte
	var types []string
	if r.MultipartForm == nil {
		return nil, nil, ""
	}
	headers := r.MultipartForm.File["photos"]
	if len(headers) > maxIncidentPhotos {
		return nil, nil, "Gửi tối đa 3 ảnh."
	}
	for _, header := range headers {
		file, err := header.Open()
		if err != nil {
			return nil, nil, "Không đọc được ảnh đã gửi."
		}
		content, err := io.ReadAll(io.LimitReader(file, maxCertFileBytes+1))
		_ = file.Close()
		switch {
		case err != nil:
			return nil, nil, "Không đọc được ảnh đã gửi."
		case len(content) == 0:
			continue // the browser sends an empty part when no photo was chosen
		case len(content) > maxCertFileBytes:
			return nil, nil, "Mỗi ảnh tối đa 10 MB."
		}
		kind := http.DetectContentType(content)
		if photoTypes[kind] == "" {
			return nil, nil, "Ảnh phải là JPEG, PNG hoặc WebP."
		}
		contents, types = append(contents, content), append(types, kind)
	}
	return contents, types, ""
}

// addIncident saves a report of sick shrimp, locks the pond, and warns: the office by name, the other households of the
// canal without naming the pond or its household.
func (s *Server) addIncident(w http.ResponseWriter, r *http.Request, c Claims) {
	ctx := r.Context()
	if err := r.ParseMultipartForm(maxIncidentBody); err != nil {
		s.incidentsPage(w, r, c, http.StatusRequestEntityTooLarge, "Không đọc được biểu mẫu, hoặc ảnh quá lớn.", "")
		return
	}
	bad := func(status int, msg string) { s.incidentsPage(w, r, c, status, msg, "") }
	inc := Incident{
		PondCode: r.FormValue("pond_code"), Symptoms: strings.TrimSpace(r.FormValue("symptoms")),
		Suspected: strings.TrimSpace(r.FormValue("suspected")), VetReported: r.FormValue("vet_reported") == "on",
		ReportedBySub: c.Sub, ReportedByName: c.Name, ReportedOn: vietnamDay(s.cfg.Now()),
	}
	switch {
	case !ValidPondCode(inc.PondCode):
		bad(http.StatusUnprocessableEntity, "Chọn ao có tôm bất thường.")
		return
	case inc.Symptoms == "" || utf8.RuneCountInString(inc.Symptoms) > maxSymptomsChars:
		bad(http.StatusUnprocessableEntity, "Mô tả dấu hiệu gồm 1 đến 500 ký tự.")
		return
	case utf8.RuneCountInString(inc.Suspected) > maxSuspectedChars:
		bad(http.StatusUnprocessableEntity, "Bệnh nghi ngờ tối đa 120 ký tự.")
		return
	}
	pond, found, err := s.store.GetPond(ctx, c.Htx, inc.PondCode)
	if err != nil {
		s.serverError(w, "get pond", err)
		return
	}
	if !found || !pond.Active {
		bad(http.StatusUnprocessableEntity, "Chọn ao có tôm bất thường.")
		return
	}
	ok, err := s.writablePond(r, c, pond)
	if errors.Is(err, errCoreDown) {
		bad(http.StatusBadGateway, "Chưa đọc được hộ nuôi từ lõi, nên chưa gửi được báo bệnh. Thử lại sau.")
		return
	}
	if !ok {
		s.forbidden(w)
		return
	}
	photos, types, msg := readPhotos(r)
	if msg != "" {
		bad(http.StatusUnprocessableEntity, msg)
		return
	}
	for i, content := range photos {
		key, err := s.core.UploadFile(ctx, userCaller(r), "bao-benh-"+inc.PondCode+"-"+strconv.Itoa(i+1)+"."+photoTypes[types[i]], types[i], content)
		if err != nil {
			s.logf("upload incident photo: %v", err)
			bad(http.StatusBadGateway, "Lõi chưa nhận ảnh, nên chưa gửi được báo bệnh. Thử lại sau.")
			return
		}
		inc.PhotoKeys = append(inc.PhotoKeys, key)
	}
	if _, err := s.store.CreateIncident(ctx, c.Htx, inc); err != nil {
		s.serverError(w, "create incident", err)
		return
	}
	if !s.warnAboutIncident(r, c, pond, inc) {
		s.incidentsPage(w, r, c, http.StatusOK, "", "Đã ghi báo bệnh và khoá xả nước của ao, nhưng chưa gửi được thông báo. Hãy báo trực tiếp cho HTX.")
		return
	}
	s.redirect(w, r, "/incidents")
}

// warnAboutIncident tells the office which pond, and the households of the other ponds on the same canal only that a
// pond of their canal is suspected. It reports whether every notice went out.
func (s *Server) warnAboutIncident(r *http.Request, c Claims, pond Pond, inc Incident) bool {
	ctx, who := r.Context(), userCaller(r)
	ok := true
	office := Notification{Roles: []string{"manager", "officer"}, Title: "Ao " + pond.Code + " báo tôm bất thường",
		Body: "Dấu hiệu: " + clip(inc.Symptoms, 300) + ". Ao đã bị khoá xả nước cho tới khi báo bệnh được đóng."}
	if err := s.core.Notify(ctx, who, office); err != nil {
		s.logf("notify office of incident: %v", err)
		ok = false
	}
	users, err := s.canalNeighbours(r, c, pond)
	if err != nil {
		s.logf("canal neighbours: %v", err)
		return false
	}
	for len(users) > 0 {
		n := min(len(users), maxNotifyUsers)
		warning := Notification{Users: users[:n], Title: "Cảnh báo dịch trên tuyến kênh " + pond.CanalCode,
			Body: "Có ao trên tuyến kênh " + pond.CanalCode + " nghi tôm bệnh. Tạm không xả nước ra kênh, theo dõi ao của mình và báo HTX khi thấy dấu hiệu lạ."}
		if err := s.core.Notify(ctx, who, warning); err != nil {
			s.logf("notify canal of incident: %v", err)
			ok = false
		}
		users = users[n:]
	}
	return ok
}

// canalNeighbours are the accounts of the households of the other active ponds on the pond's canal, without the
// pond's own household. They come from the accounts copied onto the ponds, so a farmer's report reaches them too.
func (s *Server) canalNeighbours(r *http.Request, c Claims, pond Pond) ([]string, error) {
	if pond.CanalCode == "" {
		return nil, nil
	}
	return s.canalAccounts(r, c, pond.CanalCode, pond.HouseholdID)
}

// canalAccounts are the accounts of the households of the active ponds on a canal, without the household skip.
func (s *Server) canalAccounts(r *http.Request, c Claims, canal, skip string) ([]string, error) {
	ponds, err := s.store.ListPonds(r.Context(), c.Htx)
	if err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	var users []string
	for _, p := range ponds {
		user := p.HouseholdUserID
		if p.Active && p.CanalCode == canal && p.HouseholdID != skip && user != "" && !seen[user] {
			seen[user] = true
			users = append(users, user)
		}
	}
	return users, nil
}

func clip(s string, max int) string {
	if utf8.RuneCountInString(s) <= max {
		return s
	}
	return string([]rune(s)[:max]) + "…"
}

func (s *Server) incidentOf(w http.ResponseWriter, r *http.Request, c Claims) (Incident, bool) {
	id := r.PathValue("id")
	if !uuidPattern.MatchString(id) {
		http.NotFound(w, r)
		return Incident{}, false
	}
	inc, found, err := s.store.GetIncident(r.Context(), c.Htx, id)
	if err != nil {
		s.serverError(w, "get incident", err)
		return Incident{}, false
	}
	if !found {
		http.NotFound(w, r)
		return Incident{}, false
	}
	return inc, true
}

func (s *Server) closeIncident(w http.ResponseWriter, r *http.Request, c Claims) {
	inc, ok := s.incidentOf(w, r, c)
	if !ok {
		return
	}
	done, err := s.store.CloseIncident(r.Context(), c.Htx, inc.ID, c.Name, vietnamDay(s.cfg.Now()))
	if err != nil {
		s.serverError(w, "close incident", err)
		return
	}
	if !done {
		s.incidentsPage(w, r, c, http.StatusConflict, "Báo bệnh này đã đóng.", "")
		return
	}
	s.redirect(w, r, "/incidents")
}

// incidentPhoto sends the browser to a short-lived address of one photo; a farmer only for a report of their own pond.
func (s *Server) incidentPhoto(w http.ResponseWriter, r *http.Request, c Claims) {
	inc, ok := s.incidentOf(w, r, c)
	if !ok {
		return
	}
	n, err := strconv.Atoi(r.PathValue("n"))
	if err != nil || n < 1 || n > len(inc.PhotoKeys) {
		http.NotFound(w, r)
		return
	}
	all, mine, err := s.ownPonds(r, c)
	if err != nil || !(all || mine[inc.PondCode]) {
		s.forbidden(w)
		return
	}
	link, err := s.core.FileDownloadURL(r.Context(), userCaller(r), inc.PhotoKeys[n-1])
	var failure *CoreError
	if errors.As(err, &failure) && failure.Status == http.StatusConflict {
		s.incidentsPage(w, r, c, http.StatusConflict, "Ảnh này chưa được quét sạch, nên chưa mở được.", "")
		return
	}
	if err != nil || !(strings.HasPrefix(link, "https://") || strings.HasPrefix(link, "http://")) {
		s.logf("incident photo url: %v", err)
		s.incidentsPage(w, r, c, http.StatusBadGateway, "Lõi chưa cho mở ảnh này, thử lại sau.", "")
		return
	}
	http.Redirect(w, r, link, http.StatusSeeOther)
}

// ---- canal advisories ----

// addAdvisory records an advisory for a canal, sets its water intake state, and tells the households on the canal.
func (s *Server) addAdvisory(w http.ResponseWriter, r *http.Request, c Claims) {
	code := r.Form.Get("canal_code")
	canal, found := CanalRoute{}, false
	if ValidPondCode(code) {
		var err error
		if canal, found, err = s.store.GetCanal(r.Context(), c.Htx, code); err != nil {
			s.serverError(w, "get canal", err)
			return
		}
	}
	if !found {
		s.canalsPage(w, r, c, http.StatusUnprocessableEntity, "Chọn tuyến kênh của khuyến cáo.")
		return
	}
	a := Advisory{CanalCode: code, IssuedOn: vietnamDay(s.cfg.Now()), IntakeStatus: r.Form.Get("intake_status"),
		Source: strings.TrimSpace(r.Form.Get("source")), Message: strings.TrimSpace(r.Form.Get("message")), CreatedByName: c.Name}
	bad := func(msg string) { s.canalsPage(w, r, c, http.StatusUnprocessableEntity, msg) }
	switch {
	case intakeLabels[a.IntakeStatus] == "":
		bad("Chọn tình trạng lấy nước của khuyến cáo.")
		return
	case a.Message == "" || utf8.RuneCountInString(a.Message) > maxAdvisoryChars:
		bad("Nội dung khuyến cáo gồm 1 đến 300 ký tự.")
		return
	case utf8.RuneCountInString(a.Source) > maxSourceChars:
		bad("Nguồn tối đa 120 ký tự.")
		return
	}
	if err := s.store.AddAdvisory(r.Context(), c.Htx, a); err != nil {
		s.serverError(w, "add advisory", err)
		return
	}
	users, err := s.canalAccounts(r, c, canal.Code, "")
	sent := err == nil
	for len(users) > 0 {
		n := min(len(users), maxNotifyUsers)
		notice := Notification{Users: users[:n], Title: "Khuyến cáo tuyến kênh " + canal.Code + ": " + intakeLabels[a.IntakeStatus],
			Body: clip(a.Message, 450)}
		if err := s.core.Notify(r.Context(), userCaller(r), notice); err != nil {
			sent = false
		}
		users = users[n:]
	}
	if !sent {
		s.logf("advisory notices for canal %s did not all go out: %v", canal.Code, err)
		s.canalsPage(w, r, c, http.StatusOK, "Đã lưu khuyến cáo nhưng chưa gửi được thông báo cho mọi hộ trên tuyến.")
		return
	}
	s.redirect(w, r, "/canals")
}
