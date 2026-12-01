// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"errors"
	"io"
	"net/http"
	"path"
	"strconv"
	"strings"
	"time"
)

const (
	waterDays  = 14 // the list shows the last 14 Vietnam days
	waterShown = 300
	// waterRequestTimeout is the request deadline of a reading that carries a photo: the upload, then the transaction.
	waterRequestTimeout = uploadTimeout + 5*time.Second
	maxPhotoBytes       = 10 << 20
	maxWaterBody        = maxPhotoBytes + 256<<10 // the photo and the form fields
	photoSizeText       = "Ảnh tối đa 10 MB."
	photoTypeText       = "Ảnh phải là JPEG, PNG hoặc WebP."
	photoNotReady       = "Đang quét"
	photoQuarantin      = "Bị cách ly"
)

// photoTypes are the images the plugin takes; the type is read from the bytes, never from the name the browser sends.
var photoTypes = map[string]string{"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}

// WaterRow is one reading with the plot's name.
type WaterRow struct {
	Reading  WaterReading
	PlotName string
}

// WaterPage is the data of the AWD page.
type WaterPage struct {
	Rows  []WaterRow
	Plots []Plot // the active AWD plots the caller may write on
	Today string
	Min   string // the earliest day the form accepts
}

func (s *Server) waterPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
	ctx := r.Context()
	plots, err := s.store.Plots(ctx, c.Htx)
	if err != nil {
		s.serverError(w, "list plots", err)
		return
	}
	readings, err := s.store.Readings(ctx, c.Htx, "", waterDays, s.today())
	if err != nil {
		s.serverError(w, "list readings", err)
		return
	}
	page := WaterPage{Today: s.today(), Min: addDays(s.today(), -measureBackDays)}
	names := map[string]string{}
	for _, p := range plots {
		names[p.Code] = p.Name
		if p.Active && p.AWDEnrolled && canWrite(c, p) {
			page.Plots = append(page.Plots, p)
		}
	}
	if len(readings) > waterShown {
		readings = readings[:waterShown]
	}
	for _, x := range readings {
		page.Rows = append(page.Rows, WaterRow{Reading: x, PlotName: names[x.PlotCode]})
	}
	s.render(w, r, status, "water", "Mực nước AWD", errMsg, "", page)
}

func (s *Server) listWater(w http.ResponseWriter, r *http.Request, c Claims) {
	s.waterPage(w, r, c, http.StatusOK, "")
}

// readPhoto reads the optional file part "photo": nothing when no file was chosen; the bytes and the type when it is a JPEG, PNG or
// WebP of at most 10 MB; otherwise the Vietnamese reason.
func readPhoto(r *http.Request) (content []byte, contentType, problem string) {
	if r.MultipartForm == nil {
		return nil, "", ""
	}
	headers := r.MultipartForm.File["photo"]
	if len(headers) == 0 {
		return nil, "", ""
	}
	if len(headers) > 1 {
		return nil, "", "Mỗi số đo chỉ kèm một ảnh."
	}
	file, err := headers[0].Open()
	if err != nil {
		return nil, "", "Không đọc được ảnh đã gửi."
	}
	defer file.Close()
	content, err = io.ReadAll(io.LimitReader(file, maxPhotoBytes+1))
	switch {
	case err != nil:
		return nil, "", "Không đọc được ảnh đã gửi."
	case len(content) == 0:
		return nil, "", "" // the browser sends an empty part when no photo was chosen
	case len(content) > maxPhotoBytes:
		return nil, "", photoSizeText
	}
	contentType = http.DetectContentType(content)
	if photoTypes[contentType] == "" {
		return nil, "", photoTypeText
	}
	return content, contentType, ""
}

// addWater records an AWD reading, with an optional photo. The checks that do not need the lock run first, so a refused reading
// never uploads its photo; the store checks them all again under the plot lock. The reading is stored even when the photo is not
// scanned yet (the photo page says "Đang quét"). The audit entry is written inside the transaction: the core does not take it,
// nothing is stored.
func (s *Server) addWater(w http.ResponseWriter, r *http.Request, c Claims) {
	ctx := r.Context()
	if strings.HasPrefix(r.Header.Get("Content-Type"), "multipart/") {
		if err := r.ParseMultipartForm(maxWaterBody); err != nil {
			s.waterPage(w, r, c, http.StatusBadRequest, "Không đọc được biểu mẫu. "+photoSizeText)
			return
		}
	}
	level, err := strconv.Atoi(trimmed(r.FormValue("level_cm")))
	if err != nil {
		s.waterPage(w, r, c, http.StatusBadRequest, "Mực nước là số nguyên cm, từ −50 đến +50.")
		return
	}
	in := ReadingInput{PlotCode: r.FormValue("plot_code"), MeasuredOn: r.FormValue("measured_on"), LevelCm: level, Source: "form",
		RecordedBySub: c.Sub, RecordedByName: c.Name}
	if !isOffice(c) {
		in.OwnerSub = c.Sub
	}
	today := s.today()
	var problem error
	switch {
	case !inWindow(in.MeasuredOn, today, measureBackDays):
		problem = &WindowError{"measured_on", addDays(today, -measureBackDays), today}
	default:
		problem = validateReading(in)
	}
	if problem != nil {
		status, msg := failure(problem)
		s.waterPage(w, r, c, status, msg)
		return
	}
	content, contentType, msg := readPhoto(r)
	if msg != "" {
		s.waterPage(w, r, c, http.StatusBadRequest, msg)
		return
	}
	if content != nil {
		plot, found, err := s.store.Plot(ctx, c.Htx, in.PlotCode)
		if err != nil {
			s.serverError(w, "get plot", err)
			return
		}
		if !found || !plot.Active || !plot.AWDEnrolled {
			s.waterPage(w, r, c, http.StatusBadRequest, "Thửa "+in.PlotCode+" không có hoặc không theo dõi AWD.")
			return
		}
		if !canWrite(c, plot) {
			s.waterPage(w, r, c, http.StatusForbidden, (&NotYourPlotError{Plot: in.PlotCode}).Error())
			return
		}
		verdict, err := s.store.PlotAWD(ctx, c.Htx, in.PlotCode, in.MeasuredOn)
		if err != nil {
			s.serverError(w, "plot awd", err)
			return
		}
		if verdict.HasReading {
			status, text := failure(&DuplicateReadingError{Plot: in.PlotCode, Day: in.MeasuredOn})
			s.waterPage(w, r, c, status, text)
			return
		}
		key, err := s.core.UploadFile(ctx, auditCaller(c), "ong-do-"+in.PlotCode+"-"+in.MeasuredOn+"."+photoTypes[contentType], contentType, content)
		if err != nil {
			s.logf("upload AWD photo: %v", err)
			if refusedByCore(err) {
				s.waterPage(w, r, c, http.StatusUnprocessableEntity, "Lõi không nhận ảnh này, thử lại cũng không được. Chọn ảnh khác hoặc ghi số đo không kèm ảnh.")
				return
			}
			s.waterPage(w, r, c, http.StatusBadGateway, "Lõi chưa nhận ảnh, nên chưa ghi được số đo. Thử lại sau.")
			return
		}
		in.PhotoKey = key
	}
	who := auditCaller(c)
	_, err = s.store.AddReading(ctx, c.Htx, in, today, hook(func(ctx context.Context, w TxResult) error {
		x := w.Reading
		return s.core.RecordAudit(ctx, who, auditAWDRecorded, "plot:"+x.PlotCode,
			map[string]any{"plot_code": x.PlotCode, "measured_on": x.MeasuredOn, "level_cm": x.LevelCm, "photo_key": x.PhotoKey, "recorded_by_sub": x.RecordedBySub})
	}))
	if err != nil {
		if status, text := failure(err); status != 0 {
			s.waterPage(w, r, c, status, text)
			return
		}
		s.serverError(w, "add reading", err)
		return
	}
	s.redirect(w, r, "/water")
}

// waterPhoto shows the photo of a reading: "Đang quét" while the scanner has not finished, "Bị cách ly" when it found something,
// the file as a download when it is clean.
func (s *Server) waterPhoto(w http.ResponseWriter, r *http.Request, c Claims) {
	id := r.PathValue("id")
	reading, found, err := s.store.Reading(r.Context(), c.Htx, id)
	if err != nil {
		s.serverError(w, "get reading", err)
		return
	}
	if !found || reading.PhotoKey == "" {
		http.NotFound(w, r)
		return
	}
	who := auditCaller(c)
	state, err := s.core.FileStatus(r.Context(), who, reading.PhotoKey)
	if err != nil {
		s.logf("photo status: %v", err)
		if refusedByCore(err) {
			s.render(w, r, http.StatusNotFound, "message", "Lõi không cho mở ảnh này.", "", "", "/water")
			return
		}
		s.render(w, r, http.StatusBadGateway, "message", "Lõi chưa cho mở ảnh này, thử lại sau.", "", "", "/water")
		return
	}
	switch state {
	case "pending":
		s.render(w, r, http.StatusOK, "message", "Ảnh ống đo thửa "+reading.PlotCode+": "+photoNotReady+". Thử lại sau ít phút.", "", "", "/water")
		return
	case "quarantined":
		s.render(w, r, http.StatusOK, "message", "Ảnh ống đo thửa "+reading.PlotCode+": "+photoQuarantin+", không mở được.", "", "", "/water")
		return
	}
	content, contentType, err := s.core.FileContent(r.Context(), who, reading.PhotoKey)
	var refused *CoreError
	if errors.As(err, &refused) && refused.Status == http.StatusConflict {
		s.render(w, r, http.StatusOK, "message", "Ảnh ống đo thửa "+reading.PlotCode+": "+photoNotReady+". Thử lại sau ít phút.", "", "", "/water")
		return
	}
	if err != nil {
		s.logf("photo content: %v", err)
		if refusedByCore(err) {
			s.render(w, r, http.StatusNotFound, "message", "Lõi không cho mở ảnh này.", "", "", "/water")
			return
		}
		s.render(w, r, http.StatusBadGateway, "message", "Lõi chưa cho mở ảnh này, thử lại sau.", "", "", "/water")
		return
	}
	serveAttachment(w, reading.PhotoKey, contentType, content)
}

// serveAttachment hands a stored file to the browser as a download. The name is the last segment of the key, which the core already
// made safe, cut down to plain characters again here so the header can never carry a quote or a line break.
func serveAttachment(w http.ResponseWriter, key, contentType string, content []byte) {
	name := attachmentName(path.Base(key))
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Content-Disposition", `attachment; filename="`+name+`"`)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("Content-Length", strconv.Itoa(len(content)))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(content)
}

func attachmentName(base string) string {
	var b strings.Builder
	for _, r := range base {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == '.', r == '-', r == '_':
			b.WriteRune(r)
		default:
			b.WriteByte('_')
		}
	}
	if name := strings.Trim(b.String(), "."); name != "" && len(name) <= 120 {
		return name
	}
	return "anh"
}

// refusedByCore: the core answered with a 4xx, which waiting does not change.
func refusedByCore(err error) bool {
	var refused *CoreError
	return errors.As(err, &refused) && refused.Status >= 400 && refused.Status < 500
}
