// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import "time"

// The three gates of the spec (2026-11-30, section 3.2), as plain functions of the pool and the contracts' balances so
// they can be tested number by number. The store runs them while it holds the cooperative's pool lock.
//
//  1. A household's principal (disbursed less repaid) plus what waits for its confirmation may not pass
//     max_member_bp of the pool's equity. Nobody can pass it, the manager included.
//  2. No new disbursement in the whole cooperative while overdue principal is more than max_overdue_bp of all
//     outstanding principal.
//  3. A delivery the member has not confirmed is never debt: it only counts against the caps as committed.
//
// The caps are read from the pool configuration (5 % each by default, as the spec reads Decree 113/2024, art. 19);
// the database refuses a cap above 5 %. The legal reading is not yet confirmed (see README).

// GateError is a refusal by a gate; its text is shown to the user and the answer is 409.
type GateError struct{ Msg string }

func (e *GateError) Error() string { return e.Msg }

const heldText = "Hợp đồng đang tạm dừng giao vật tư vì có nguy cơ trả chậm. Kế toán hoặc trưởng HTX bỏ tạm dừng ở trang Hợp đồng vay trước."

func refuse(msg string) error { return &GateError{Msg: msg} }

// MemberCap is the most principal one household may owe: equity times max_member_bp, rounded down.
func MemberCap(p Pool) int64 { return p.EquityVND * int64(p.MaxMemberBP) / 10000 }

// Exposure sums the principal owed in the cooperative and the part of it that is overdue.
type Exposure struct {
	Outstanding int64
	Overdue     int64
}

func exposure(contracts []Contract, today time.Time) Exposure {
	var e Exposure
	for _, c := range contracts {
		e.Outstanding += c.Outstanding()
		if c.Overdue(today) {
			e.Overdue += c.Outstanding()
		}
	}
	return e
}

// OverdueBlocked is gate 2: overdue over outstanding is more than max_overdue_bp (compared without division).
func OverdueBlocked(p Pool, e Exposure) bool {
	return e.Outstanding > 0 && e.Overdue*10000 > e.Outstanding*int64(p.MaxOverdueBP)
}

// committed is what a household owes plus what waits for its confirmation, over all its contracts.
func committed(contracts []Contract, household string) int64 {
	var sum int64
	for _, c := range contracts {
		if c.HouseholdID == household {
			sum += c.Outstanding() + c.PendingVND
		}
	}
	return sum
}

func findContract(contracts []Contract, id string) (Contract, bool) {
	for _, c := range contracts {
		if c.ID == id {
			return c, true
		}
	}
	return Contract{}, false
}

// checkNewDelivery runs before a delivery is written: the contract is not past due, the contract's limit holds, gate 1
// with the new amount, and gate 2.
func checkNewDelivery(p Pool, contracts []Contract, contractID string, amount int64, today time.Time) error {
	c, ok := findContract(contracts, contractID)
	if !ok {
		return refuse("Không có hợp đồng vay này.")
	}
	if c.HeldAt != nil {
		return refuse(heldText)
	}
	if today.After(c.DueOn) {
		return refuse("Hợp đồng đã quá hạn trả, không giao thêm vật tư trên hợp đồng này.")
	}
	if c.ConfirmedVND+c.PendingVND+amount > c.LimitVND {
		return refuse("Vượt hạn mức hợp đồng: đã giao " + moneyText(c.ConfirmedVND+c.PendingVND) + " trên hạn mức " + moneyText(c.LimitVND) + ".")
	}
	if cap := MemberCap(p); committed(contracts, c.HouseholdID)+amount > cap {
		return refuse("Vượt trần cho vay mỗi thành viên (" + bpText(p.MaxMemberBP) + " vốn cho vay = " + moneyText(cap) + "): hộ " +
			c.HouseholdName + " đang nợ và chờ nhận " + moneyText(committed(contracts, c.HouseholdID)) + ".")
	}
	if e := exposure(contracts, today); OverdueBlocked(p, e) {
		return refuse(overdueText(p, e))
	}
	return nil
}

// checkConfirm runs when the member confirms receipt, which is the disbursement. The delivery is already in the
// contract's pending amount, so gate 1 adds nothing; the pool or the overdue may have changed since it was written.
func checkConfirm(p Pool, contracts []Contract, d Delivery, today time.Time) error {
	c, ok := findContract(contracts, d.ContractID)
	if !ok {
		return refuse("Không có hợp đồng vay này.")
	}
	if c.HeldAt != nil {
		return refuse(heldText)
	}
	if cap := MemberCap(p); committed(contracts, c.HouseholdID) > cap {
		return refuse("Vượt trần cho vay mỗi thành viên (" + moneyText(cap) + "), nên chưa giải ngân được phiếu giao này.")
	}
	if e := exposure(contracts, today); OverdueBlocked(p, e) {
		return refuse(overdueText(p, e))
	}
	return nil
}

// checkRepayment: a repayment is at most what the contract still owes.
func checkRepayment(contracts []Contract, contractID string, amount int64) error {
	c, ok := findContract(contracts, contractID)
	if !ok {
		return refuse("Không có hợp đồng vay này.")
	}
	if amount > c.Outstanding() {
		return refuse("Số trả lớn hơn dư nợ của hợp đồng (" + moneyText(c.Outstanding()) + ").")
	}
	return nil
}

func overdueText(p Pool, e Exposure) string {
	return "Đang khoá mọi khoản giải ngân mới: nợ quá hạn " + moneyText(e.Overdue) + " trên tổng dư nợ " + moneyText(e.Outstanding) +
		", vượt " + bpText(p.MaxOverdueBP) + ". Thu hồi nợ quá hạn trước."
}
