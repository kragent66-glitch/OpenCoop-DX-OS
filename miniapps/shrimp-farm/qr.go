// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"bytes"
	"fmt"
	"strings"

	"rsc.io/qr"
)

const (
	quietZone = 4   // modules of white around the symbol, as the QR standard asks
	qrPixels  = 240 // the size on the page; the viewBox keeps it sharp
)

// QRCodeSVG draws the QR code of text as an SVG: black modules on a white square with a quiet zone.
// The symbol comes from rsc.io/qr (error correction level M); this function only turns its modules into one path.
// The SVG has no style attribute and no script, so the pages' content security policy lets it through.
func QRCodeSVG(text string) ([]byte, error) {
	code, err := qr.Encode(text, qr.M)
	if err != nil {
		return nil, fmt.Errorf("the text does not fit in a QR code: %w", err)
	}
	side := code.Size + 2*quietZone
	var path bytes.Buffer
	for y := 0; y < code.Size; y++ {
		for x := 0; x < code.Size; x++ {
			if !code.Black(x, y) {
				continue
			}
			run := 1
			for x+run < code.Size && code.Black(x+run, y) {
				run++
			}
			fmt.Fprintf(&path, "M%d %dh%dv1h-%dz", x+quietZone, y+quietZone, run, run)
			x += run - 1
		}
	}
	var svg bytes.Buffer
	fmt.Fprintf(&svg, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %d %d" width="%d" height="%d" role="img" aria-label="Mã QR của trang truy xuất" shape-rendering="crispEdges">`, side, side, qrPixels, qrPixels)
	fmt.Fprintf(&svg, `<rect width="%d" height="%d" fill="#fff"/><path fill="#000" d="%s"/></svg>`, side, side, path.String())
	return svg.Bytes(), nil
}

// LotURL is the public address of the trace page of a lot, or "" when the plugin does not know its public address.
func LotURL(publicBase, htx, lotCode string) string {
	if publicBase == "" {
		return ""
	}
	return strings.TrimRight(publicBase, "/") + appPrefix + "/public/" + htx + "/lot/" + lotCode
}
