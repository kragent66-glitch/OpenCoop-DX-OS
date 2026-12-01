// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"fmt"
	"net/http"
	"time"
)

// The multi-market PHI gate (spec, section 3.1). Before a ticket for orchard O, market M and harvest date H is saved,
// every spray of O in the 365 days up to H is checked for M, and the ticket is refused when:
//   - a pesticide sprayed in that window is banned for M;
//   - a sprayed pesticide has no pre-harvest interval declared for M (missing data is never guessed: fail closed);
//   - H is before the spray date plus the interval of M.
// The same orchard can then deliver to VN while EU still waits. CheckPHI is pure: the store gathers the sprays inside
// the transaction that locks the orchard and saves the ticket, so a spray recorded at the same moment cannot slip by.

// phiLookbackDays is the window of sprays the gate reads, and of the ban rule.
const phiLookbackDays = 365

// SprayFact is one spray of the orchard as the gate needs it, already for the market of the ticket.
type SprayFact struct {
	Pesticide     string
	PerformedOn   time.Time
	BannedMarkets []string
	PHIDays       *int // nil when the pesticide has no interval for the market
}

// Reasons of a refusal.
const (
	phiBanned  = "banned"
	phiMissing = "missing"
	phiWaiting = "waiting"
)

// GateError is a refusal of one of the plugin's gates: the HTTP status and the Vietnamese text the page shows.
type GateError struct {
	Status  int
	Reason  string
	Message string
}

func (e *GateError) Error() string { return e.Message }

// PHIBlock is a refusal of the PHI gate, with what the page needs to explain it.
type PHIBlock struct {
	Reason     string
	Pesticide  string
	SprayedOn  time.Time
	PHIDays    int
	EarliestOn time.Time // for "waiting": the first date the fruit may be harvested for the market
	DaysLeft   int       // for "waiting": days from the harvest date to EarliestOn
}

// CheckPHI applies the gate to the sprays of one orchard for market and harvest date (both calendar dates). It returns
// nil when the fruit may be taken. When several sprays refuse, a ban comes first, then missing data, then the wait
// that ends last, so the message names the reason that holds longest.
func CheckPHI(market string, harvestOn time.Time, sprays []SprayFact) *PHIBlock {
	var missing, waiting *PHIBlock
	from := harvestOn.AddDate(0, 0, -phiLookbackDays)
	for _, s := range sprays {
		if s.PerformedOn.After(harvestOn) || s.PerformedOn.Before(from) {
			continue // after the harvest, or outside the window
		}
		for _, banned := range s.BannedMarkets {
			if banned == market {
				return &PHIBlock{Reason: phiBanned, Pesticide: s.Pesticide, SprayedOn: s.PerformedOn}
			}
		}
		if s.PHIDays == nil {
			if missing == nil {
				missing = &PHIBlock{Reason: phiMissing, Pesticide: s.Pesticide, SprayedOn: s.PerformedOn}
			}
			continue
		}
		earliest := s.PerformedOn.AddDate(0, 0, *s.PHIDays)
		if harvestOn.Before(earliest) && (waiting == nil || earliest.After(waiting.EarliestOn)) {
			waiting = &PHIBlock{Reason: phiWaiting, Pesticide: s.Pesticide, SprayedOn: s.PerformedOn, PHIDays: *s.PHIDays,
				EarliestOn: earliest, DaysLeft: int(earliest.Sub(harvestOn).Hours() / 24)}
		}
	}
	if missing != nil {
		return missing
	}
	return waiting
}

// gateError turns a PHI refusal into the 409 the page shows, in Vietnamese, naming the pesticide, the market and,
// when the fruit only has to wait, the first date it may be harvested.
func (b *PHIBlock) gateError(orchardCode, market string) *GateError {
	var text string
	switch b.Reason {
	case phiBanned:
		text = fmt.Sprintf("Không nhận phiếu cho thị trường %s: vườn %s đã phun %s ngày %s, thuốc này bị cấm ở thị trường %s.",
			market, orchardCode, b.Pesticide, b.SprayedOn.Format("02/01/2006"), market)
	case phiMissing:
		text = fmt.Sprintf("Không nhận phiếu cho thị trường %s: vườn %s đã phun %s ngày %s nhưng thuốc này chưa khai thời gian cách ly cho thị trường %s. Hãy khai ở mục Thuốc và cách ly; thiếu dữ liệu thì hệ thống không đoán.",
			market, orchardCode, b.Pesticide, b.SprayedOn.Format("02/01/2006"), market)
	default:
		text = fmt.Sprintf("Chưa hết thời gian cách ly cho thị trường %s: vườn %s phun %s ngày %s, cách ly %d ngày. Ngày sớm nhất được thu: %s (còn %d ngày).",
			market, orchardCode, b.Pesticide, b.SprayedOn.Format("02/01/2006"), b.PHIDays, b.EarliestOn.Format("02/01/2006"), b.DaysLeft)
	}
	return &GateError{Status: http.StatusConflict, Reason: "phi_" + b.Reason, Message: text}
}
