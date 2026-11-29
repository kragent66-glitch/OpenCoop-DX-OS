// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"os"
	"strings"
	"testing"
)

// The vector in testdata/qr_vector.svg was decoded back to its text with an independent QR reader
// (see the README of the plugin), so a change of the library that changes the symbol shows up here.
const qrVectorText = "https://example.org/apps/shrimp-farm/public/ST/lot/ST-20261130-1"

func TestQRMatchesTheKnownVector(t *testing.T) {
	want, err := os.ReadFile("testdata/qr_vector.svg")
	if err != nil {
		t.Fatal(err)
	}
	got, err := QRCodeSVG(qrVectorText)
	if err != nil {
		t.Fatal(err)
	}
	if strings.TrimSpace(string(got)) != strings.TrimSpace(string(want)) {
		t.Errorf("the SVG differs from testdata/qr_vector.svg:\n%s", got)
	}
}

func TestQRIsASquareSVGWithAQuietZone(t *testing.T) {
	got, err := QRCodeSVG("A")
	if err != nil {
		t.Fatal(err)
	}
	svg := string(got)
	// Version 1 is 21 modules; the quiet zone adds 4 on each side.
	for _, want := range []string{`viewBox="0 0 29 29"`, `xmlns="http://www.w3.org/2000/svg"`, `role="img"`, `<path `} {
		if !strings.Contains(svg, want) {
			t.Errorf("SVG lacks %s: %s", want, svg)
		}
	}
	for _, not := range []string{"<script", "style=", "href"} {
		if strings.Contains(svg, not) {
			t.Errorf("SVG must not contain %q", not)
		}
	}
}

func TestQRRefusesTextThatDoesNotFit(t *testing.T) {
	if _, err := QRCodeSVG(strings.Repeat("x", 5000)); err == nil {
		t.Error("want an error for text over the QR capacity")
	}
}

func TestLotURLIsThePublicAddressOfTheTracePage(t *testing.T) {
	if got := LotURL("https://demo.example.org/", "ST", "ST-20261130-1"); got != "https://demo.example.org/apps/shrimp-farm/public/ST/lot/ST-20261130-1" {
		t.Errorf("LotURL = %q", got)
	}
	if got := LotURL("", "ST", "ST-20261130-1"); got != "" {
		t.Errorf("without a public address there is no URL, got %q", got)
	}
}
