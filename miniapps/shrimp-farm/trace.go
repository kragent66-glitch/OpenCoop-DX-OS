// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"html/template"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"
)

// lotCodePattern is <HTX>-<YYYYMMDD>-<n>: checked before the store or the core hears of a path segment.
var lotCodePattern = regexp.MustCompile(`^[A-Z0-9_-]{1,20}-\d{8}-\d{1,4}$`)

// traceFeedingDays is how many days before the harvest date the trace page lists feedings: the 30 days
// harvest date minus 30 up to harvest date minus 1.
const traceFeedingDays = 30

const (
	auditCacheTTL = 60 * time.Second
	auditCacheMax = 500
)

// auditCache keeps the audit answer of a lot for a short time. An anonymous view would otherwise cost one core call,
// and the core allows an app 300 calls a minute for everything it does. It drops the oldest entry past its bound.
type auditCache struct {
	mu      sync.Mutex
	now     func() time.Time
	ttl     time.Duration
	max     int
	entries map[string]auditEntry
	order   []string // keys, oldest first
}

type auditEntry struct {
	result AuditResult
	at     time.Time
}

func newAuditCache(now func() time.Time, ttl time.Duration, max int) *auditCache {
	return &auditCache{now: now, ttl: ttl, max: max, entries: map[string]auditEntry{}}
}

func (c *auditCache) get(key string) (AuditResult, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	entry, ok := c.entries[key]
	if !ok || c.now().Sub(entry.at) >= c.ttl {
		return AuditResult{}, false
	}
	return entry.result, true
}

func (c *auditCache) put(key string, result AuditResult) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if _, exists := c.entries[key]; exists {
		for i, k := range c.order {
			if k == key {
				c.order = append(c.order[:i], c.order[i+1:]...)
				break
			}
		}
	}
	c.entries[key] = auditEntry{result: result, at: c.now()}
	c.order = append(c.order, key)
	for len(c.order) > c.max {
		delete(c.entries, c.order[0])
		c.order = c.order[1:]
	}
}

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
	feedings, err := s.store.LotFeedings(ctx, htx, lot.PondCode, lot.HarvestedOn.AddDate(0, 0, -traceFeedingDays), lot.HarvestedOn.AddDate(0, 0, -1))
	if err != nil {
		s.serverError(w, "lot feedings", err)
		return
	}
	page := TracePage{Lot: lot, Feedings: feedings, Chain: chainUnknown}
	// App mode: a visitor has no token, so the page reads the chain as the app, for the cooperative of the path.
	key := htx + "/" + code
	result, cached := s.audit.get(key)
	var auditErr error
	if !cached {
		result, auditErr = s.core.AuditEvents(ctx, Caller{Htx: htx}, lotSubjectLabel+code)
		if auditErr == nil {
			s.audit.put(key, result)
		}
	}
	if auditErr != nil {
		s.logf("audit events of %s: %v", code, auditErr)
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

// chainOf picks the newest harvest event of the lot (the list is newest first) and the verdict. A lot code can be
// reused after a rolled-back transaction, and the event of an earlier attempt must not be the one shown.
func chainOf(result AuditResult) (verdict, hash string) {
	for i := 0; i < len(result.Events); i++ {
		if result.Events[i].Op == auditOpHarvest {
			if result.ChainIntact {
				return chainIntact, result.Events[i].EventHash
			}
			return chainBroken, result.Events[i].EventHash
		}
	}
	return chainNoEvent, ""
}
