// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"encoding/json"
	"errors"
	"net/http"
)

// loan.remind (spec 2026-12-02, section 7): after a person approved it, tell the member and the officers that a contract still owes.
// The payload names the contract and nothing else; the balance is computed again from the app's own records, so an old suggestion
// never reminds a household that has paid.

const auditOpReminded = "LOAN_REMINDED"

func (s *Server) remindContract(w http.ResponseWriter, r *http.Request, c Claims) {
	var body struct {
		ContractID string `json:"contract_id"`
	}
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if decoder.Decode(&body) != nil || !uuidPattern.MatchString(body.ContractID) {
		messageVI(w, http.StatusBadRequest, "Thiếu hoặc sai mã hợp đồng.")
		return
	}
	ctx := r.Context()
	contracts, err := s.store.ListContracts(ctx, c.Htx)
	if err != nil {
		s.serverError(w, "list contracts", err)
		return
	}
	ct, found := findContract(contracts, body.ContractID)
	if !found {
		messageVI(w, http.StatusNotFound, "Không có hợp đồng vay này trong HTX.")
		return
	}
	today := vietnamDay(s.cfg.Now())
	_, book, err := s.store.LoanBook(ctx, c.Htx, ct.HouseholdID, ct.SeasonCode)
	if err != nil {
		s.serverError(w, "read loan book", err)
		return
	}
	owed := computeBalance(book, today)
	if owed.PrincipalVND+owed.AdvancesVND == 0 {
		messageVI(w, http.StatusConflict, "Hộ "+ct.HouseholdName+" không còn nợ gốc hay tạm ứng trên hợp đồng này, nên không cần nhắc.")
		return
	}
	text := "Hộ " + ct.HouseholdName + " (vụ " + ct.SeasonCode + ") còn nợ gốc " + moneyText(owed.PrincipalVND) + ", lãi tính đến hôm nay " +
		moneyText(owed.InterestVND) + ", tạm ứng điện " + moneyText(owed.AdvancesVND) + ". Hạn trả " + viDay(ct.DueOn) + "."
	// Two calls, since the core takes roles or users, never both. Each has its own key for the day: approving again tells nobody twice.
	day := today.Format(dateLayout)
	audiences := []struct {
		key  string
		note Notification
	}{{"officer", Notification{Roles: []string{"officer"}, Title: "Nhắc thu hồi nợ", Body: text, Link: "/officer/apps/coop-finance/contracts"}}}
	if ct.MemberUserID != "" {
		audiences = append([]struct {
			key  string
			note Notification
		}{{"member", Notification{Users: []string{ct.MemberUserID}, Title: "Nhắc trả nợ", Link: "/farmer/apps/coop-finance/mine",
			Body: "Hợp đồng vay vụ " + ct.SeasonCode + " còn nợ gốc " + moneyText(owed.PrincipalVND) + ", tạm ứng điện " + moneyText(owed.AdvancesVND) +
				", hạn trả " + viDay(ct.DueOn) + ". Vui lòng trả nợ đúng hạn."}}}, audiences...)
	}
	var told []string
	for _, a := range audiences {
		key := "remind:" + ct.ID + ":" + day + ":" + a.key
		if sent, err := s.store.ReminderSent(ctx, c.Htx, key); err != nil {
			s.serverError(w, "check reminder", err)
			return
		} else if !sent {
			if err := s.core.Notify(ctx, Caller{Htx: c.Htx}, a.note); err != nil {
				s.logf("reminder not sent: %v", err)
				var failure *CoreError
				if errors.As(err, &failure) && failure.Status == http.StatusTooManyRequests {
					messageVI(w, http.StatusTooManyRequests, "Đã tới giới hạn thông báo trong một giờ. Thử lại sau.")
				} else {
					messageVI(w, http.StatusBadGateway, "Chưa gửi được thông báo. Thử lại sau.")
				}
				return
			}
			if err := s.store.MarkReminderSent(ctx, c.Htx, key); err != nil {
				s.serverError(w, "mark reminder", err)
				return
			}
		}
		told = append(told, a.key)
	}
	auditKey := "remind:" + ct.ID + ":" + day + ":audit"
	if done, err := s.store.ReminderSent(ctx, c.Htx, auditKey); err != nil {
		s.serverError(w, "check reminder audit", err)
		return
	} else if !done {
		if err := s.core.RecordAudit(ctx, Caller{Htx: c.Htx}, auditOpReminded, "loan:"+ct.ID,
			map[string]any{"approved_by_sub": c.Sub, "principal_vnd": owed.PrincipalVND, "advances_vnd": owed.AdvancesVND, "told": told}); err != nil {
			s.logf("reminder not recorded: %v", err)
			messageVI(w, http.StatusBadGateway, "Đã gửi thông báo nhưng chưa ghi được vào chuỗi kiểm toán. Thử lại sau.")
			return
		}
		if err := s.store.MarkReminderSent(ctx, c.Htx, auditKey); err != nil {
			s.serverError(w, "mark reminder audit", err)
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"reminded": told})
}
