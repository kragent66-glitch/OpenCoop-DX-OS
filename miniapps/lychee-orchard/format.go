// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net/http"
	"strconv"
	"strings"
)

// parseFinite reads a decimal number; NaN and Inf parse without an error, so they are refused here.
func parseFinite(text string) (float64, error) {
	x, err := strconv.ParseFloat(text, 64)
	if err == nil && (math.IsNaN(x) || math.IsInf(x, 0)) {
		err = errors.New("not a finite number")
	}
	return x, err
}

// viDay writes an ISO day (YYYY-MM-DD) as dd/mm/yyyy; anything else comes back unchanged.
func viDay(iso string) string {
	if len(iso) != 10 || iso[4] != '-' || iso[7] != '-' {
		return iso
	}
	return iso[8:] + "/" + iso[5:7] + "/" + iso[:4]
}

// grouped writes a whole number with dots between thousands, as Vietnamese text does: 460000 is "460.000".
func grouped(n int) string {
	sign := ""
	if n < 0 {
		sign, n = "-", -n
	}
	digits := strconv.Itoa(n)
	for i := len(digits) - 3; i > 0; i -= 3 {
		digits = digits[:i] + "." + digits[i:]
	}
	return sign + digits
}

// Option is one entry of a select.
type Option struct{ Value, Label string }

var marketOptions = []Option{{"CN", "Trung Quốc"}, {"JP", "Nhật Bản"}, {"US", "Hoa Kỳ"}, {"AU", "Úc"}, {"EU", "Liên minh châu Âu"}, {"KR", "Hàn Quốc"}, {"OTHER", "Thị trường khác"}}

func marketLabel(code string) string {
	for _, o := range marketOptions {
		if o.Value == code {
			return o.Label
		}
	}
	return code
}

const coreNotAcceptedText = "Lõi chưa nhận được, chưa ghi; thử lại"

var fieldLabels = map[string]string{"harvested_on": "thu hoạch", "sprayed_on": "phun"}

// failure turns an error of the store into the status and the Vietnamese text of the page; status 0 means an unexpected error.
func failure(err error) (int, string) {
	var window *WindowError
	var blocked *PhiBlockedError
	var notYours *NotYourBlockError
	var rule *RuleError
	var notAccepted *CoreNotAccepted
	var retry *DuplicateKeyRetry
	switch {
	case errors.As(err, &window):
		return http.StatusBadRequest, fmt.Sprintf("Ngày %s phải từ %s đến %s.", fieldLabels[window.Field], viDay(window.Min), viDay(window.Max))
	case errors.As(err, &blocked):
		return http.StatusConflict, blocked.text()
	case errors.As(err, &notYours):
		return http.StatusForbidden, notYours.Error()
	case errors.As(err, &rule):
		return http.StatusUnprocessableEntity, rule.MessageVI
	case errors.As(err, &notAccepted):
		return http.StatusBadGateway, coreNotAcceptedText
	case errors.Is(err, context.DeadlineExceeded):
		return http.StatusBadGateway, coreNotAcceptedText
	case errors.As(err, &retry):
		return http.StatusConflict, "Mã bị trùng khi ghi cùng lúc; thử lại."
	}
	return 0, ""
}

func trimmed(value string) string { return strings.TrimSpace(value) }
