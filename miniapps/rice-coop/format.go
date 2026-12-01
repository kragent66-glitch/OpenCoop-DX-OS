// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
)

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

var rotationOptions = []Option{{"RICE_ONLY", "Lúa thuần"}, {"RICE_SHRIMP", "Luân canh lúa–tôm"}}
var inputKindOptions = []Option{{"SEED", "Giống"}, {"FERTILIZER", "Phân bón"}, {"PESTICIDE", "Thuốc bảo vệ thực vật"}, {"OTHER", "Khác"}}
var inputUnitOptions = []Option{{"kg", "kg"}, {"g", "g"}, {"l", "lít"}, {"ml", "ml"}}

func optionLabel(options []Option, value string) string {
	for _, o := range options {
		if o.Value == value {
			return o.Label
		}
	}
	return value
}

// stageLabels name the six milestones of the crop calendar.
var stageLabels = map[string]string{"SOWING": "Gieo sạ", "TILLERING": "Đẻ nhánh", "PANICLE": "Làm đòng", "FLOWERING": "Trổ bông", "RIPENING": "Chín sữa", "HARVEST": "Thu hoạch"}

func stageLabel(stage string) string {
	if label := stageLabels[stage]; label != "" {
		return label
	}
	return stage
}

const coreNotAcceptedText = "Lõi chưa nhận được, chưa ghi; thử lại"

var fieldLabels = map[string]string{"measured_on": "đo", "applied_on": "dùng vật tư", "harvested_on": "thu hoạch"}

// failure turns an error of the store into the status and the Vietnamese text of the page; status 0 means an unexpected error.
func failure(err error) (int, string) {
	var window *WindowError
	var duplicate *DuplicateReadingError
	var closed *SeasonClosedError
	var notYours *NotYourPlotError
	var rule *RuleError
	var notAccepted *CoreNotAccepted
	var retry *DuplicateKeyRetry
	switch {
	case errors.As(err, &window):
		return http.StatusBadRequest, fmt.Sprintf("Ngày %s phải từ %s đến %s.", fieldLabels[window.Field], viDay(window.Min), viDay(window.Max))
	case errors.As(err, &duplicate):
		return http.StatusConflict, fmt.Sprintf("Thửa %s đã có số đo ngày %s", duplicate.Plot, viDay(duplicate.Day))
	case errors.As(err, &closed):
		return http.StatusConflict, closed.Error()
	case errors.As(err, &notYours):
		return http.StatusForbidden, notYours.Error()
	case errors.As(err, &rule):
		return http.StatusBadRequest, rule.MessageVI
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
