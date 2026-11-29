// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"html/template"
	"net/http"
	"regexp"
	"strings"
)

// lotCodePattern is <HTX>-<YYYYMMDD>-<n>: checked before the store or the core hears of a path segment.
var lotCodePattern = regexp.MustCompile(`^[A-Z0-9_-]{1,20}-\d{8}-\d{1,4}$`)

const traceFeedingDays = 30

// Chain verdicts the page can show.
const (
	chainIntact  = "intact"   // the harvest event is there and the chain is whole
	chainBroken  = "broken"   // the harvest event is there and the chain is not whole
	chainNoEvent = "no_event" // the core has no event for this lot: the empty answer "intact" proves nothing
	chainUnknown = "unknown"  // the core did not answer
)

// TracePage is the data of the public trace page. It holds no person and no name of a pond.
type TracePage struct {
	Lot       Harvest
	Feedings  []Feeding
	EventHash string
	Chain     string
	QR        template.HTML
	QRURL     string
}

// traceLot is the public page of a lot: pond, date, weight, the feedings before the harvest, the audit hash and the
// state of the audit chain. The cooperative is the one in the path (the web only serves it when the app is enabled there).
func (s *Server) traceLot(w http.ResponseWriter, r *http.Request) {
	htx, code := r.PathValue("htx"), r.PathValue("code")
	if !htxPattern.MatchString(htx) || !lotCodePattern.MatchString(code) || !strings.HasPrefix(code, htx+"-") {
		http.NotFound(w, r)
		return
	}
	ctx := r.Context()
	lot, found, err := s.store.GetHarvest(ctx, htx, code)
	if err != nil {
		s.serverError(w, "get harvest", err)
		return
	}
	if !found {
		http.NotFound(w, r)
		return
	}
	feedings, err := s.store.LotFeedings(ctx, htx, lot.PondCode, lot.HarvestedOn.AddDate(0, 0, -traceFeedingDays), lot.HarvestedOn)
	if err != nil {
		s.serverError(w, "lot feedings", err)
		return
	}
	page := TracePage{Lot: lot, Feedings: feedings, Chain: chainUnknown}
	// App mode: a visitor has no token, so the page reads the chain as the app, for the cooperative of the path.
	result, err := s.core.AuditEvents(ctx, Caller{Htx: htx}, lotSubjectLabel+code)
	if err != nil {
		s.logf("audit events of %s: %v", code, err)
	} else {
		page.Chain, page.EventHash = chainOf(result)
	}
	if address := LotURL(s.cfg.PublicBaseURL, htx, code); address != "" {
		if svg, err := QRCodeSVG(address); err == nil {
			page.QR, page.QRURL = template.HTML(svg), address // #nosec: the SVG is drawn here from booleans, no input text is in it
		}
	}
	s.render(w, r, http.StatusOK, "trace", "Truy xuất lô "+code, "", "", page)
}

// chainOf picks the harvest event (the oldest of the lot's events: the list is newest first) and the verdict.
func chainOf(result AuditResult) (verdict, hash string) {
	for i := len(result.Events) - 1; i >= 0; i-- {
		if result.Events[i].Op == auditOpHarvest {
			if result.ChainIntact {
				return chainIntact, result.Events[i].EventHash
			}
			return chainBroken, result.Events[i].EventHash
		}
	}
	return chainNoEvent, ""
}
