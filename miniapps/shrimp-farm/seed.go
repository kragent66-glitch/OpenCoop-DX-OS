// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"errors"
	"io"
	"math"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// Seed (spec 2026-11-30, Q2): the approved hatcheries, their quarantine certificates and the seed batches stocked into
// ponds. The Seed Gate: a batch is saved only with a certificate whose file the core's scanner found clean.

const (
	maxCertFileBytes   = 10 << 20 // the core takes at most 10 MB through PUT /files/content
	maxUploadBody      = maxCertFileBytes + 64<<10
	maxHatcheryName    = 120
	maxHatcheryAddress = 200
	maxLicenseChars    = 60
	maxCertNoChars     = 60
	maxSeedSizeChars   = 20
	maxPostCount       = 100000000
	certsShown         = 30
	batchesShown       = 200
	maxBatchBackDays   = 60 // a batch is recorded at most 60 days after it was stocked
)

// certTypes are the file types a certificate may be (what the browser sends is not trusted: the bytes decide).
var certTypes = map[string]string{"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "application/pdf": "pdf"}

var certNoPattern = regexp.MustCompile(`^[\p{L}\p{N} ./_-]+$`)

var fileStatusLabels = map[string]string{"pending": "Đang quét", "clean": "Sạch", "quarantined": "Bị cách ly"}

// ---- hatcheries ----

// HatcheryRow is one line of the hatchery list.
type HatcheryRow struct {
	Hatchery Hatchery
	Batches  int
	Scored   int
	Survival string // the mean survival of the scored batches, "" when none is scored
}

type HatcheriesPage struct {
	Rows       []HatcheryRow
	CanApprove bool
}

// percent writes a share with one decimal and a decimal comma, as Vietnamese text does: 72,5 %.
func percent(v float64) string {
	return strings.Replace(strconv.FormatFloat(v, 'f', 1, 64), ".", ",", 1) + " %"
}

func (s *Server) hatcheriesPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
	list, err := s.store.ListHatcheries(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "list hatcheries", err)
		return
	}
	scores, err := s.store.HatcheryScores(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "hatchery scores", err)
		return
	}
	byCode := map[string]HatcheryScore{}
	for _, sc := range scores {
		byCode[sc.Code] = sc
	}
	page := HatcheriesPage{CanApprove: c.Has("manager")}
	for _, h := range list {
		row := HatcheryRow{Hatchery: h, Batches: byCode[h.Code].Batches, Scored: byCode[h.Code].Scored}
		if avg := byCode[h.Code].AvgSurvival; avg != nil {
			row.Survival = percent(*avg)
		}
		page.Rows = append(page.Rows, row)
	}
	s.render(w, r, status, "hatcheries", "Trại giống", errMsg, "", page)
}

func (s *Server) listHatcheries(w http.ResponseWriter, r *http.Request, c Claims) {
	s.hatcheriesPage(w, r, c, http.StatusOK, "")
}

// saveHatchery adds or changes a hatchery. Approving one is the manager's decision: an officer's save keeps the
// approval as it was (a new hatchery starts not approved).
func (s *Server) saveHatchery(w http.ResponseWriter, r *http.Request, c Claims) {
	h := Hatchery{
		Code:      r.Form.Get("code"),
		Name:      strings.TrimSpace(r.Form.Get("name")),
		Address:   strings.TrimSpace(r.Form.Get("address")),
		LicenseNo: strings.TrimSpace(r.Form.Get("license_no")),
	}
	bad := func(msg string) { s.hatcheriesPage(w, r, c, http.StatusUnprocessableEntity, msg) }
	switch {
	case !ValidPondCode(h.Code):
		bad(`Mã trại gồm chữ, số, "-" hoặc "_", bắt đầu bằng chữ hoặc số, tối đa 40 ký tự.`)
		return
	case h.Name == "" || utf8.RuneCountInString(h.Name) > maxHatcheryName:
		bad("Tên trại gồm 1 đến 120 ký tự.")
		return
	case utf8.RuneCountInString(h.Address) > maxHatcheryAddress:
		bad("Địa chỉ tối đa 200 ký tự.")
		return
	case utf8.RuneCountInString(h.LicenseNo) > maxLicenseChars:
		bad("Số giấy phép tối đa 60 ký tự.")
		return
	}
	before, existed, err := s.store.GetHatchery(r.Context(), c.Htx, h.Code)
	if err != nil {
		s.serverError(w, "get hatchery", err)
		return
	}
	if c.Has("manager") {
		h.Approved = r.Form.Get("approved") == "on"
	} else if existed {
		h.Approved = before.Approved
	}
	if err := s.store.SaveHatchery(r.Context(), c.Htx, h); err != nil {
		s.serverError(w, "save hatchery", err)
		return
	}
	s.redirect(w, r, "/hatcheries")
}

// ---- quarantine certificates ----

type CertRow struct {
	Cert        QuarantineCert
	Hatchery    string
	FileStatus  string // pending, clean, quarantined, or "" when the core did not answer
	StatusLabel string
}

type CertsPage struct {
	Rows       []CertRow
	Hatcheries []Hatchery // the approved ones, for the form
	Today      time.Time
}

// certStatuses asks the core for the scan state of each certificate, at most four at a time.
func (s *Server) certStatuses(r *http.Request, certs []QuarantineCert) []string {
	out := make([]string, len(certs))
	limit := make(chan struct{}, 4)
	done := make(chan struct{})
	for i, cert := range certs {
		go func() {
			limit <- struct{}{}
			defer func() { <-limit; done <- struct{}{} }()
			state, err := s.core.FileStatus(r.Context(), userCaller(r), cert.FileKey)
			if err != nil {
				s.logf("file status: %v", err)
				return
			}
			out[i] = state
		}()
	}
	for range certs {
		<-done
	}
	return out
}

func (s *Server) certsPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
	certs, err := s.store.ListCerts(r.Context(), c.Htx, certsShown)
	if err != nil {
		s.serverError(w, "list certificates", err)
		return
	}
	hatcheries, err := s.store.ListHatcheries(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "list hatcheries", err)
		return
	}
	names := map[string]string{}
	page := CertsPage{Today: vietnamDay(s.cfg.Now())}
	for _, h := range hatcheries {
		names[h.Code] = h.Name
		if h.Approved {
			page.Hatcheries = append(page.Hatcheries, h)
		}
	}
	states := s.certStatuses(r, certs)
	notice := ""
	for i, cert := range certs {
		label := fileStatusLabels[states[i]]
		if label == "" {
			label, notice = "Chưa rõ", "Chưa hỏi được lõi về kết quả quét của một số giấy."
		}
		page.Rows = append(page.Rows, CertRow{Cert: cert, Hatchery: names[cert.HatcheryCode], FileStatus: states[i], StatusLabel: label})
	}
	s.render(w, r, status, "certificates", "Giấy kiểm dịch", errMsg, notice, page)
}

func (s *Server) listCerts(w http.ResponseWriter, r *http.Request, c Claims) {
	s.certsPage(w, r, c, http.StatusOK, "")
}

// readCertFile reads the uploaded file of the form and decides its type from its bytes.
func readCertFile(r *http.Request) (content []byte, contentType, msg string) {
	file, _, err := r.FormFile("file")
	if err != nil {
		return nil, "", "Chọn ảnh hoặc tệp PDF của giấy kiểm dịch."
	}
	defer file.Close()
	content, err = io.ReadAll(io.LimitReader(file, maxCertFileBytes+1))
	if err != nil {
		return nil, "", "Không đọc được tệp đã gửi."
	}
	if len(content) == 0 {
		return nil, "", "Tệp đã gửi rỗng."
	}
	if len(content) > maxCertFileBytes {
		return nil, "", "Tệp lớn hơn 10 MB. Chụp lại ảnh nhỏ hơn hoặc nén PDF."
	}
	contentType = http.DetectContentType(content)
	if _, ok := certTypes[contentType]; !ok {
		return nil, "", "Giấy kiểm dịch phải là ảnh JPEG, PNG, WebP hoặc tệp PDF."
	}
	return content, contentType, ""
}

// addCert sends the file to the core (which scans it) and keeps the certificate's key and details.
func (s *Server) addCert(w http.ResponseWriter, r *http.Request, c Claims) {
	if err := r.ParseMultipartForm(maxUploadBody); err != nil {
		s.certsPage(w, r, c, http.StatusRequestEntityTooLarge, "Không đọc được biểu mẫu, hoặc tệp lớn hơn 10 MB.")
		return
	}
	bad := func(msg string) { s.certsPage(w, r, c, http.StatusUnprocessableEntity, msg) }
	cert := QuarantineCert{
		HatcheryCode:   r.FormValue("hatchery_code"),
		CertNo:         strings.TrimSpace(r.FormValue("cert_no")),
		UploadedBySub:  c.Sub,
		UploadedByName: c.Name,
	}
	issued, okIssued := parseDay(r.FormValue("issued_on"))
	today := vietnamDay(s.cfg.Now())
	switch {
	case cert.CertNo == "" || utf8.RuneCountInString(cert.CertNo) > maxCertNoChars || !certNoPattern.MatchString(cert.CertNo):
		bad("Số giấy kiểm dịch gồm chữ, số, khoảng trắng, dấu chấm, gạch hoặc gạch chéo, tối đa 60 ký tự.")
		return
	case !okIssued || issued.After(today) || issued.Before(today.AddDate(-1, 0, 0)):
		bad("Ngày cấp phải trong vòng một năm tới hôm nay.")
		return
	}
	cert.IssuedOn = issued
	hatchery, found, err := s.store.GetHatchery(r.Context(), c.Htx, cert.HatcheryCode)
	if err != nil {
		s.serverError(w, "get hatchery", err)
		return
	}
	if !found || !hatchery.Approved {
		bad("Chọn một trại giống đã được duyệt.")
		return
	}
	content, contentType, msg := readCertFile(r)
	if msg != "" {
		bad(msg)
		return
	}
	cert.Filename = "kiem-dich-" + cert.HatcheryCode + "." + certTypes[contentType]
	key, err := s.core.UploadFile(r.Context(), userCaller(r), cert.Filename, contentType, content)
	if err != nil {
		s.logf("upload certificate: %v", err)
		s.certsPage(w, r, c, http.StatusBadGateway, "Lõi chưa nhận tệp giấy kiểm dịch, thử lại sau.")
		return
	}
	cert.FileKey = key
	if _, err := s.store.AddCert(r.Context(), c.Htx, cert); err != nil {
		s.serverError(w, "add certificate", err)
		return
	}
	s.redirect(w, r, "/certificates")
}

// certFile sends the browser to a short-lived address of the certificate's file; the core gives one only when clean.
func (s *Server) certFile(w http.ResponseWriter, r *http.Request, c Claims) {
	id := r.PathValue("id")
	if !uuidPattern.MatchString(id) {
		http.NotFound(w, r)
		return
	}
	cert, found, err := s.store.GetCert(r.Context(), c.Htx, id)
	if err != nil {
		s.serverError(w, "get certificate", err)
		return
	}
	if !found {
		http.NotFound(w, r)
		return
	}
	link, err := s.core.FileDownloadURL(r.Context(), userCaller(r), cert.FileKey)
	var failure *CoreError
	if errors.As(err, &failure) && failure.Status == http.StatusConflict {
		s.certsPage(w, r, c, http.StatusConflict, "Tệp này chưa được quét sạch, nên chưa mở được.")
		return
	}
	if err != nil || !(strings.HasPrefix(link, "https://") || strings.HasPrefix(link, "http://")) {
		s.logf("certificate download url: %v", err)
		s.certsPage(w, r, c, http.StatusBadGateway, "Lõi chưa cho mở tệp này, thử lại sau.")
		return
	}
	http.Redirect(w, r, link, http.StatusSeeOther)
}

// ---- seed batches ----

type BatchRow struct {
	Batch    SeedBatch
	Hatchery string
	Survival string
}

type BatchesPage struct {
	Rows       []BatchRow
	CanEdit    bool
	Ponds      []Pond
	Hatcheries []Hatchery
	Certs      []QuarantineCert // the newest certificates the scanner found clean; the gate asks again on save
	Plans      []CropPlan       // the PLANNED plans, to tie a batch to
	Today      time.Time
}

func (s *Server) batchesPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
	batches, err := s.store.ListSeedBatches(r.Context(), c.Htx, batchesShown)
	if err != nil {
		s.serverError(w, "list seed batches", err)
		return
	}
	hatcheries, err := s.store.ListHatcheries(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "list hatcheries", err)
		return
	}
	names := map[string]string{}
	page := BatchesPage{CanEdit: c.Has("manager") || c.Has("officer"), Today: vietnamDay(s.cfg.Now())}
	for _, h := range hatcheries {
		names[h.Code] = h.Name
		if h.Approved {
			page.Hatcheries = append(page.Hatcheries, h)
		}
	}
	for _, b := range batches {
		row := BatchRow{Batch: b, Hatchery: names[b.HatcheryCode]}
		if b.SurvivalPct != nil {
			row.Survival = percent(*b.SurvivalPct)
		}
		page.Rows = append(page.Rows, row)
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
		certs, err := s.store.ListCerts(r.Context(), c.Htx, certsShown)
		if err != nil {
			s.serverError(w, "list certificates", err)
			return
		}
		// Offer only the clean ones. When the core cannot say for one, it is offered: the gate asks again on save.
		for i, state := range s.certStatuses(r, certs) {
			if state == "clean" || state == "" {
				page.Certs = append(page.Certs, certs[i])
			}
		}
		plans, err := s.store.ListPlans(r.Context(), c.Htx, "", plansShown)
		if err != nil {
			s.serverError(w, "list plans", err)
			return
		}
		for _, p := range plans {
			if p.Status == PlanPlanned {
				page.Plans = append(page.Plans, p)
			}
		}
	}
	s.render(w, r, status, "batches", "Lô giống", errMsg, "", page)
}

func (s *Server) listBatches(w http.ResponseWriter, r *http.Request, c Claims) {
	s.batchesPage(w, r, c, http.StatusOK, "")
}

// addBatch checks the form, the pond, the hatchery, the plan and the certificate, then asks the core whether the
// certificate's file is clean: the Seed Gate. Only then is the batch saved.
func (s *Server) addBatch(w http.ResponseWriter, r *http.Request, c Claims) {
	bad := func(status int, msg string) { s.batchesPage(w, r, c, status, msg) }
	b := SeedBatch{
		PondCode:      r.Form.Get("pond_code"),
		PlanID:        r.Form.Get("plan_id"),
		HatcheryCode:  r.Form.Get("hatchery_code"),
		CertID:        r.Form.Get("cert_id"),
		SeedSize:      strings.TrimSpace(r.Form.Get("seed_size")),
		SPFVerified:   r.Form.Get("spf_verified") == "on",
		CreatedBySub:  c.Sub,
		CreatedByName: c.Name,
	}
	stocked, okStocked := parseDay(r.Form.Get("stocked_on"))
	count, countErr := strconv.Atoi(strings.TrimSpace(r.Form.Get("post_count")))
	today := vietnamDay(s.cfg.Now())
	switch {
	case !ValidPondCode(b.PondCode):
		bad(http.StatusUnprocessableEntity, "Chọn ao thả giống.")
		return
	case b.PlanID != "" && !uuidPattern.MatchString(b.PlanID):
		bad(http.StatusUnprocessableEntity, "Lịch thả không hợp lệ.")
		return
	case !uuidPattern.MatchString(b.CertID):
		bad(http.StatusUnprocessableEntity, "Lô giống phải kèm giấy kiểm dịch. Tải giấy kiểm dịch lên trước.")
		return
	case !okStocked || stocked.After(today) || stocked.Before(today.AddDate(0, 0, -maxBatchBackDays)):
		bad(http.StatusUnprocessableEntity, "Ngày thả phải từ 60 ngày trước tới hôm nay.")
		return
	case countErr != nil || count <= 0 || count > maxPostCount:
		bad(http.StatusUnprocessableEntity, "Số lượng giống là số nguyên con, lớn hơn 0.")
		return
	case utf8.RuneCountInString(b.SeedSize) > maxSeedSizeChars:
		bad(http.StatusUnprocessableEntity, "Cỡ giống tối đa 20 ký tự (ví dụ PL12).")
		return
	}
	b.StockedOn, b.PostCount = stocked, count
	ctx := r.Context()
	pond, found, err := s.store.GetPond(ctx, c.Htx, b.PondCode)
	if err != nil {
		s.serverError(w, "get pond", err)
		return
	}
	if !found || !pond.Active {
		bad(http.StatusUnprocessableEntity, "Ao này không có hoặc đã ngừng.")
		return
	}
	hatchery, found, err := s.store.GetHatchery(ctx, c.Htx, b.HatcheryCode)
	if err != nil {
		s.serverError(w, "get hatchery", err)
		return
	}
	if !found || !hatchery.Approved {
		bad(http.StatusUnprocessableEntity, "Chỉ nhận giống từ trại đã được duyệt.")
		return
	}
	if b.PlanID != "" {
		plans, err := s.store.ListPlans(ctx, c.Htx, "", plansShown)
		if err != nil {
			s.serverError(w, "list plans", err)
			return
		}
		ok := false
		for _, p := range plans {
			ok = ok || (p.ID == b.PlanID && p.PondCode == b.PondCode && p.Status == PlanPlanned)
		}
		if !ok {
			bad(http.StatusUnprocessableEntity, "Lịch thả đã chọn không phải lịch đang xếp của ao này.")
			return
		}
	}
	cert, found, err := s.store.GetCert(ctx, c.Htx, b.CertID)
	if err != nil {
		s.serverError(w, "get certificate", err)
		return
	}
	if !found {
		bad(http.StatusUnprocessableEntity, "Lô giống phải kèm giấy kiểm dịch. Tải giấy kiểm dịch lên trước.")
		return
	}
	if cert.HatcheryCode != b.HatcheryCode {
		bad(http.StatusUnprocessableEntity, "Giấy kiểm dịch đã chọn là của trại giống khác.")
		return
	}
	// The Seed Gate: the scan state is asked now, not remembered, because the scanner may quarantine a file late.
	state, err := s.core.FileStatus(ctx, userCaller(r), cert.FileKey)
	if err != nil {
		s.logf("seed gate file status: %v", err)
		bad(http.StatusBadGateway, "Chưa hỏi được lõi về kết quả quét giấy kiểm dịch, nên chưa nhận lô giống. Thử lại sau.")
		return
	}
	switch state {
	case "clean":
	case "pending":
		bad(http.StatusUnprocessableEntity, "Giấy kiểm dịch đang được quét virus. Chờ ít phút rồi lưu lại.")
		return
	default:
		bad(http.StatusUnprocessableEntity, "Tệp giấy kiểm dịch đã bị cách ly vì không an toàn. Tải lại giấy kiểm dịch khác.")
		return
	}
	if _, err := s.store.CreateSeedBatch(ctx, c.Htx, b); err != nil {
		s.serverError(w, "create seed batch", err)
		return
	}
	s.redirect(w, r, "/seed-batches")
}

// setSurvival records the survival of a batch at the end of the season; it scores the hatchery.
func (s *Server) setSurvival(w http.ResponseWriter, r *http.Request, c Claims) {
	id := r.PathValue("id")
	if !uuidPattern.MatchString(id) {
		http.NotFound(w, r)
		return
	}
	pct, err := strconv.ParseFloat(strings.ReplaceAll(strings.TrimSpace(r.Form.Get("survival_pct")), ",", "."), 64)
	if err != nil || math.IsNaN(pct) || pct < 0 || pct > 100 {
		s.batchesPage(w, r, c, http.StatusUnprocessableEntity, "Tỉ lệ sống là số từ 0 đến 100.")
		return
	}
	done, err := s.store.SetSurvival(r.Context(), c.Htx, id, math.Round(pct*100)/100)
	if err != nil {
		s.serverError(w, "set survival", err)
		return
	}
	if !done {
		http.NotFound(w, r)
		return
	}
	s.redirect(w, r, "/seed-batches")
}
