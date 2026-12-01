// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"embed"
	"net/http"
	"path"
)

// The stylesheet of the app. The web proxy sends every app page with style-src 'self' and no 'unsafe-inline', so an
// inline <style> would be dropped by the browser; the palette is served by the app instead, under a protected path for
// the pages of signed-in users and under the cooperative's public path for the trace page.

//go:embed static/dragon-fruit.css
var stylesheet []byte

const (
	styleFile       = "dragon-fruit.css"
	fieldStylePath  = "/field/" + styleFile
	maxStyleAgeSecs = "3600"
)

// publicStylePath is the stylesheet under the public prefix of a cooperative (the web proxy serves /public/<HTX>/... only).
func publicStylePath(htx string) string { return "/public/" + htx + "/" + styleFile }

func serveStyle(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "text/css; charset=utf-8")
	w.Header().Set("Cache-Control", "public, max-age="+maxStyleAgeSecs)
	_, _ = w.Write(stylesheet)
}

func (s *Server) fieldStyle(w http.ResponseWriter, _ *http.Request, _ Claims) { serveStyle(w) }

func (s *Server) publicStyle(w http.ResponseWriter, r *http.Request) {
	if !htxPattern.MatchString(r.PathValue("htx")) {
		http.NotFound(w, r)
		return
	}
	serveStyle(w)
}

// The font stylesheet and the Be Vietnam Pro files (OFL-1.1) it names, for the pages of signed-in users.

//go:embed static/dragon-fruit-fonts.css
var fontsStylesheet []byte

//go:embed static/fonts/BeVietnamPro-Regular.woff2 static/fonts/BeVietnamPro-SemiBold.woff2 static/fonts/BeVietnamPro-Bold.woff2
var fontFiles embed.FS

const (
	fontsFile      = "dragon-fruit-fonts.css"
	fieldFontsPath = "/field/" + fontsFile
	maxFontAgeSecs = "604800"
)

func (s *Server) fieldFonts(w http.ResponseWriter, _ *http.Request, _ Claims) {
	w.Header().Set("Content-Type", "text/css; charset=utf-8")
	w.Header().Set("Cache-Control", "public, max-age="+maxStyleAgeSecs)
	_, _ = w.Write(fontsStylesheet)
}

// fieldFont serves one embedded font file; any other name is a 404 (the embedded set is the allowlist).
func (s *Server) fieldFont(w http.ResponseWriter, r *http.Request, _ Claims) {
	data, err := fontFiles.ReadFile("static/fonts/" + path.Base(r.PathValue("file")))
	if err != nil || path.Base(r.PathValue("file")) != r.PathValue("file") {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "font/woff2")
	w.Header().Set("Cache-Control", "public, max-age="+maxFontAgeSecs)
	_, _ = w.Write(data)
}
