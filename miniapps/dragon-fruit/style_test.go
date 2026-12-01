// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"net/http"
	"strings"
	"testing"
)

// The review of #161: the web proxy sends pages with style-src 'self', so the palette is a stylesheet of the app.
func TestPaletteIsAStylesheetOfTheApp(t *testing.T) {
	server, store, _ := lotsFixture(t)
	page := do(server, "GET", "/field/orchards", farmer, nil)
	mustContain(t, page, `<link rel="stylesheet" href="/apps/dragon-fruit/field/dragon-fruit.css">`)
	mustNotContain(t, page, "<style")
	css := do(server, "GET", "/field/dragon-fruit.css", farmer, nil)
	mustStatus(t, css, http.StatusOK)
	if got := css.Header().Get("Content-Type"); got != "text/css; charset=utf-8" {
		t.Errorf("content type = %q", got)
	}
	for _, colour := range []string{"#A3155A", "#8E1446", "#F2C230", "#3F7A1F", "#C2410C"} {
		if !strings.Contains(css.Body.String(), colour) {
			t.Errorf("the stylesheet lacks %s", colour)
		}
	}
	mustStatus(t, do(server, "GET", "/field/dragon-fruit.css", "", nil), http.StatusUnauthorized)
	// The public trace page links the copy under the cooperative's public path, which a visitor may load.
	lot := lotOfFixture(t, server, store)
	trace := do(server, "GET", "/public/BT/lot/"+lot.QRToken, "", nil)
	mustContain(t, trace, `href="/apps/dragon-fruit/public/BT/dragon-fruit.css"`)
	mustNotContain(t, trace, "<style")
	mustStatus(t, do(server, "GET", "/public/BT/dragon-fruit.css", "", nil), http.StatusOK)
	mustStatus(t, do(server, "GET", "/public/b%20t/dragon-fruit.css", "", nil), http.StatusNotFound)
}

// Be Vietnam Pro comes from the app itself (the proxy's CSP allows fonts from 'self' only), for signed-in pages only.
func TestFontsAreServedBySignedInPagesOnly(t *testing.T) {
	server, store, _ := lotsFixture(t)
	page := do(server, "GET", "/field/orchards", farmer, nil)
	mustContain(t, page, `<link rel="stylesheet" href="/apps/dragon-fruit/field/dragon-fruit-fonts.css">`)
	css := do(server, "GET", "/field/dragon-fruit-fonts.css", farmer, nil)
	mustStatus(t, css, http.StatusOK)
	mustContain(t, css, `url("fonts/BeVietnamPro-Regular.woff2")`, "Be Vietnam Pro")
	font := do(server, "GET", "/field/fonts/BeVietnamPro-Bold.woff2", farmer, nil)
	mustStatus(t, font, http.StatusOK)
	if font.Header().Get("Content-Type") != "font/woff2" || font.Body.Len() < 10000 {
		t.Errorf("font: %q, %d bytes", font.Header().Get("Content-Type"), font.Body.Len())
	}
	for _, bad := range []string{"OFL.txt", "nope.woff2", "..%2fdragon-fruit.css"} {
		mustStatus(t, do(server, "GET", "/field/fonts/"+bad, farmer, nil), http.StatusNotFound)
	}
	mustStatus(t, do(server, "GET", "/field/fonts/BeVietnamPro-Bold.woff2", "", nil), http.StatusUnauthorized)
	// The public page spends no request of the visitor's limit on fonts.
	lot := lotOfFixture(t, server, store)
	mustNotContain(t, do(server, "GET", "/public/BT/lot/"+lot.QRToken, "", nil), "dragon-fruit-fonts.css")
}
