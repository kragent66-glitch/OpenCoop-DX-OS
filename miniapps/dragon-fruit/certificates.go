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
)

// Certificate scans (VietGAP of an orchard, the PUC and PHC certificates) go to the core's file store, which a scanner
// checks; the app keeps only the key the core built. A file is handed out only once the scanner found it clean.

// certificateTypes are the kinds of file accepted, by the type sniffed from the bytes (never the browser's word),
// with the extension the stored name gets. The core accepts the same four among its types.
var certificateTypes = map[string]string{
	"application/pdf": ".pdf",
	"image/jpeg":      ".jpg",
	"image/png":       ".png",
	"image/webp":      ".webp",
}

// certTarget is what holds a certificate: a growing-area code, a packing facility or an orchard.
type certTarget struct {
	name string // the start of the stored file name: puc, phc or vietgap
	back string // the page to go back to
	key  func(ctx context.Context, htx, code string) (key string, found bool, err error)
	set  func(ctx context.Context, htx, code, key string) (bool, error)
}

func (s *Server) certTargets() map[string]certTarget {
	return map[string]certTarget{
		"puc": {name: "puc", back: "/manage/codes",
			key: func(ctx context.Context, htx, code string) (string, bool, error) {
				a, found, err := s.store.GetGrowingArea(ctx, htx, code)
				return a.CertFileKey, found, err
			}, set: s.store.SetGrowingAreaCert},
		"phc": {name: "phc", back: "/manage/codes",
			key: func(ctx context.Context, htx, code string) (string, bool, error) {
				f, found, err := s.store.GetFacility(ctx, htx, code)
				return f.CertFileKey, found, err
			}, set: s.store.SetFacilityCert},
		"vietgap": {name: "vietgap", back: "/field/orchards",
			key: func(ctx context.Context, htx, code string) (string, bool, error) {
				o, found, err := s.store.GetOrchard(ctx, htx, code)
				return o.VietGAPFileKey, found, err
			}, set: s.store.SetOrchardVietGAP},
	}
}

// readUpload streams the one file field of a multipart form into memory, up to maxCertFileBytes (the root file system is
// read-only, so nothing may spill to a temporary file). It answers the content type sniffed from the bytes.
func readUpload(r *http.Request) ([]byte, string, error) {
	reader, err := r.MultipartReader()
	if err != nil {
		return nil, "", err
	}
	for {
		part, err := reader.NextPart()
		if err != nil {
			return nil, "", err // io.EOF: no file field at all
		}
		if part.FormName() != "file" {
			_ = part.Close()
			continue
		}
		data, err := io.ReadAll(io.LimitReader(part, maxCertFileBytes+1))
		if err != nil {
			return nil, "", err
		}
		if len(data) == 0 || len(data) > maxCertFileBytes {
			return nil, "", errors.New("the file is empty or too large")
		}
		return data, http.DetectContentType(data), nil
	}
}

// uploadCertificate stores the scan of one certificate. The code in the path is checked against the cooperative's
// own rows before anything is sent to the core.
func (s *Server) uploadCertificate(kind string) func(http.ResponseWriter, *http.Request, Claims) {
	return func(w http.ResponseWriter, r *http.Request, c Claims) {
		target := s.certTargets()[kind]
		code := r.PathValue("code")
		if !certCodePattern.MatchString(code) {
			http.NotFound(w, r)
			return
		}
		_, found, err := target.key(r.Context(), c.Htx, code)
		if err != nil {
			s.serverError(w, "find certificate holder", err)
			return
		}
		if !found {
			http.NotFound(w, r)
			return
		}
		data, sniffed, err := readUpload(r)
		if err != nil {
			s.certificateMessage(w, r, http.StatusUnprocessableEntity, "Chọn một tệp PDF, JPEG, PNG hoặc WebP, tối đa 10 MB.", target.back)
			return
		}
		ext, allowed := certificateTypes[sniffed]
		if !allowed {
			s.certificateMessage(w, r, http.StatusUnprocessableEntity, "Tệp phải là PDF, JPEG, PNG hoặc WebP.", target.back)
			return
		}
		key, err := s.core.UploadFile(r.Context(), userCaller(r), target.name+"-"+code+ext, sniffed, data)
		if err != nil {
			s.logf("upload certificate: %v", err)
			s.certificateMessage(w, r, http.StatusBadGateway, "Kho tệp của lõi chưa nhận tệp này, thử lại sau.", target.back)
			return
		}
		if _, err := target.set(r.Context(), c.Htx, code, key); err != nil {
			s.serverError(w, "save certificate key", err)
			return
		}
		s.certificateMessage(w, r, http.StatusOK, "Đã tải chứng nhận lên. Tệp đang được quét virus; khi quét xong mới tải về được.", target.back)
	}
}

// downloadCertificate streams the clean file from the core as an attachment; the web proxy refuses a redirect outside
// /apps/dragon-fruit/, so the app serves the bytes directly once the scanner found them clean.
func (s *Server) downloadCertificate(kind string) func(http.ResponseWriter, *http.Request, Claims) {
	return func(w http.ResponseWriter, r *http.Request, c Claims) {
		target := s.certTargets()[kind]
		code := r.PathValue("code")
		if !certCodePattern.MatchString(code) {
			http.NotFound(w, r)
			return
		}
		key, found, err := target.key(r.Context(), c.Htx, code)
		if err != nil {
			s.serverError(w, "find certificate", err)
			return
		}
		if !found || key == "" {
			http.NotFound(w, r)
			return
		}
		status, err := s.core.FileStatus(r.Context(), userCaller(r), key)
		if err != nil {
			s.logf("file status: %v", err)
			s.certificateMessage(w, r, http.StatusBadGateway, "Chưa hỏi được trạng thái tệp từ lõi, thử lại sau.", target.back)
			return
		}
		switch status {
		case FileClean:
		case FileQuarantined:
			s.certificateMessage(w, r, http.StatusConflict, "Tệp chứng nhận bị cách ly vì không qua được bước quét virus. Hãy tải lên bản khác.", target.back)
			return
		default:
			s.certificateMessage(w, r, http.StatusConflict, "Tệp đang được quét virus, thử lại sau ít phút.", target.back)
			return
		}
		content, contentType, err := s.core.FileContent(r.Context(), userCaller(r), key)
		var failure *CoreError
		if errors.As(err, &failure) && failure.Status == http.StatusConflict {
			s.certificateMessage(w, r, http.StatusConflict, "Tệp đang được quét virus, thử lại sau ít phút.", target.back)
			return
		}
		if err != nil {
			s.logf("file content: %v", err)
			s.certificateMessage(w, r, http.StatusBadGateway, "Kho tệp của lõi chưa trả được tệp này, thử lại sau.", target.back)
			return
		}
		serveAttachment(w, key, contentType, content)
	}
}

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
	return "chung-nhan"
}

// MessagePage is a short page with one message and a way back.
type MessagePage struct {
	Back string
}

func (s *Server) certificateMessage(w http.ResponseWriter, r *http.Request, status int, text, back string) {
	errMsg, notice := text, ""
	if status < 300 {
		errMsg, notice = "", text
	}
	s.render(w, r, status, "message", "Chứng nhận", errMsg, notice, MessagePage{Back: back})
}
