// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"html/template"
	"net/http"
	"regexp"
	"sync"
	"time"
)

var (
	// lotCodePattern is DF-<HTX>-<YYYYMMDD>-<n>: checked before the store hears of a path segment.
	lotCodePattern = regexp.MustCompile(`^DF-[A-Z0-9_-]{1,20}-\d{8}-\d{1,6}$`)
	tokenPattern   = regexp.MustCompile(`^[0-9a-f]{32}$`)
)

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
	chainIntact  = "intact"   // the lot's event is there and the chain is whole
	chainBroken  = "broken"   // the lot's event is there and the chain is not whole
	chainNoEvent = "no_event" // the core has no event for this lot: the empty answer "intact" proves nothing
	chainUnknown = "unknown"  // the core did not answer
)

// TracePage is the data of the public trace page. It holds no household, no person and no price.
type TracePage struct {
	Trace     TraceData
	EventHash string
	Chain     string
	QR        template.HTML
	QRURL     string
}

// traceLot is the public page of a lot (spec, section 3.5): growing-area codes, flowering cycles, harvest dates, the
// sprays and their intervals, the packing facility, the certificates on file and the audit chain. The cooperative is
// the one in the path (the web serves it only when the app is enabled there) and the token is random.
func (s *Server) traceLot(w http.ResponseWriter, r *http.Request) {
	htx, token := r.PathValue("htx"), r.PathValue("token")
	if !htxPattern.MatchString(htx) || !tokenPattern.MatchString(token) {
		http.NotFound(w, r)
		return
	}
	ctx := r.Context()
	lot, found, err := s.store.GetLotByToken(ctx, htx, token)
	if err != nil {
		s.serverError(w, "get lot", err)
		return
	}
	if !found {
		http.NotFound(w, r)
		return
	}
	trace, err := s.store.Trace(ctx, htx, lot)
	if err != nil {
		s.serverError(w, "trace", err)
		return
	}
	page := TracePage{Trace: trace, Chain: chainUnknown}
	// App mode: a visitor has no token, so the page reads the chain as the app, for the cooperative of the path.
	key := htx + "/" + lot.LotCode
	result, cached := s.audit.get(key)
	var auditErr error
	if !cached {
		result, auditErr = s.core.AuditEvents(ctx, Caller{Htx: htx}, lotSubject+lot.LotCode)
		if auditErr == nil {
			s.audit.put(key, result)
		}
	}
	if auditErr != nil {
		s.logf("audit events of %s: %v", lot.LotCode, auditErr)
	} else {
		page.Chain, page.EventHash = chainOf(result)
	}
	if address := TraceURL(s.cfg.PublicBaseURL, htx, token); address != "" {
		if svg, err := QRCodeSVG(address); err == nil {
			page.QR, page.QRURL = template.HTML(svg), address // #nosec: the SVG is drawn here from booleans, no input text is in it
		}
	}
	s.render(w, r, http.StatusOK, "trace", "Truy xuất lô "+lot.LotCode, "", "", page)
}

// chainOf picks the newest lot event (the list is newest first) and the verdict.
func chainOf(result AuditResult) (verdict, hash string) {
	for _, event := range result.Events {
		if event.Op == auditOpLot {
			if result.ChainIntact {
				return chainIntact, event.EventHash
			}
			return chainBroken, event.EventHash
		}
	}
	return chainNoEvent, ""
}
