// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"fmt"
	"math"
	"net/http"
	"sort"
	"strings"
	"time"
)

// The three gates of packing and shipping (spec, sections 3.2 to 3.4), as pure functions: the store calls them inside
// the transaction that holds the rows they judge.

// defaultShrinkagePct is the threshold of a cooperative that set none (spec, section 3.4).
const defaultShrinkagePct = 8.0

// CheckSegregation is the market segregation gate: every ticket of a batch is a live ticket of the batch's market and
// in no other batch, so domestic fruit never goes into an EU or CN batch.
func CheckSegregation(market string, tickets []Ticket, packed map[string]bool) *GateError {
	if len(tickets) == 0 {
		return &GateError{Status: http.StatusUnprocessableEntity, Reason: "no_ticket", Message: "Chọn ít nhất một phiếu cân cho mẻ đóng gói."}
	}
	for _, t := range tickets {
		switch {
		case t.Voided:
			return &GateError{Status: http.StatusConflict, Reason: "voided",
				Message: fmt.Sprintf("Phiếu của vườn %s ngày %s đã hủy, không đưa vào mẻ được.", t.OrchardCode, t.HarvestedOn.Format("02/01/2006"))}
		case packed[t.ID]:
			return &GateError{Status: http.StatusConflict, Reason: "packed",
				Message: fmt.Sprintf("Phiếu của vườn %s ngày %s đã nằm trong một mẻ khác.", t.OrchardCode, t.HarvestedOn.Format("02/01/2006"))}
		case t.Market != market:
			return &GateError{Status: http.StatusConflict, Reason: "segregation",
				Message: fmt.Sprintf("Không trộn thị trường: phiếu của vườn %s cân cho thị trường %s, còn mẻ này đóng cho %s.", t.OrchardCode, t.Market, market)}
		}
	}
	return nil
}

// MassBalance is the packing mass-balance gate. kg_out above kg_in is refused (422); a shrinkage above the
// cooperative's threshold needs a reason, and is then saved with alert set so the managers are told.
func MassBalance(kgIn, kgOut, thresholdPct float64, reason string) (shrinkagePct float64, alert bool, gate *GateError) {
	if kgIn <= 0 || kgOut <= 0 || math.IsNaN(kgOut) {
		return 0, false, &GateError{Status: http.StatusUnprocessableEntity, Reason: "mass", Message: "Khối lượng thành phẩm phải lớn hơn 0."}
	}
	if kgOut > kgIn {
		return 0, false, &GateError{Status: http.StatusUnprocessableEntity, Reason: "mass_balance",
			Message: fmt.Sprintf("Khối lượng thành phẩm %s kg lớn hơn khối lượng đầu vào %s kg của các phiếu: không cân bằng khối lượng.", number(kgOut), number(kgIn))}
	}
	shrinkagePct = math.Round((kgIn-kgOut)/kgIn*10000) / 100
	if shrinkagePct > thresholdPct {
		if strings.TrimSpace(reason) == "" {
			return shrinkagePct, true, &GateError{Status: http.StatusUnprocessableEntity, Reason: "shrinkage_reason",
				Message: fmt.Sprintf("Hao hụt %.2f%% vượt ngưỡng %.2f%% của HTX: nhập lý do hao hụt mới lưu được mẻ.", shrinkagePct, thresholdPct)}
		}
		return shrinkagePct, true, nil
	}
	return shrinkagePct, false, nil
}

// LotOrchard is one orchard whose fruit is in a lot, with its growing-area code (nil when it has none).
type LotOrchard struct {
	Code string
	PUC  *GrowingArea
}

// LotFacts are what the PUC & PHC gate reads about a batch inside the transaction that makes its lot.
type LotFacts struct {
	Market   Market
	Orchards []LotOrchard
	Facility *Facility // nil when the batch has no packing facility
	KgOut    float64
	PackedOn time.Time
	Lotted   bool // the batch already has its lot
}

func allows(markets []string, market string) bool {
	for _, m := range markets {
		if m == market {
			return true
		}
	}
	return false
}

// CheckExportCodes is the PUC & PHC validity gate (spec, section 3.2). For a market that requires them, every orchard
// of the lot needs a growing-area code listing the market and valid on the export day, and the packing facility a code
// listing the market and not expired. One orchard failing refuses the whole lot, and the message names every orchard
// that fails.
func CheckExportCodes(facts LotFacts, exportOn time.Time) *GateError {
	market := facts.Market.Code
	var problems []string
	if facts.Market.RequiresPUC {
		var failing []string
		for _, o := range facts.Orchards {
			switch {
			case o.PUC == nil:
				failing = append(failing, fmt.Sprintf("vườn %s chưa có mã vùng trồng", o.Code))
			case !allows(o.PUC.AllowedMarkets, market):
				failing = append(failing, fmt.Sprintf("vườn %s: mã vùng trồng %s không có thị trường %s", o.Code, o.PUC.Code, market))
			case exportOn.Before(o.PUC.ValidFrom) || exportOn.After(o.PUC.ValidTo):
				failing = append(failing, fmt.Sprintf("vườn %s: mã vùng trồng %s hết hiệu lực (%s đến %s)", o.Code, o.PUC.Code,
					o.PUC.ValidFrom.Format("02/01/2006"), o.PUC.ValidTo.Format("02/01/2006")))
			}
		}
		sort.Strings(failing)
		problems = append(problems, failing...)
	}
	if facts.Market.RequiresPHC {
		switch f := facts.Facility; {
		case f == nil:
			problems = append(problems, "mẻ chưa có cơ sở đóng gói")
		case !allows(f.AllowedMarkets, market):
			problems = append(problems, fmt.Sprintf("cơ sở đóng gói %s không có thị trường %s", f.Code, market))
		case exportOn.After(f.ValidTo):
			problems = append(problems, fmt.Sprintf("mã cơ sở đóng gói %s hết hạn ngày %s", f.Code, f.ValidTo.Format("02/01/2006")))
		}
	}
	if len(problems) == 0 {
		return nil
	}
	return &GateError{Status: http.StatusConflict, Reason: "puc_phc",
		Message: fmt.Sprintf("Không tạo được lô xuất %s, cả lô bị chặn: %s.", market, strings.Join(problems, "; "))}
}

// LotCode is DF-<HTX>-<YYYYMMDD>-<n>, n counting the lots of the cooperative on that day from 1.
func LotCode(htx string, day time.Time, n int) string {
	return fmt.Sprintf("DF-%s-%s-%d", htx, day.Format("20060102"), n)
}
