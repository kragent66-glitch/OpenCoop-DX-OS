# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Recompute the WP16-02 expected values from the SYNTHETIC golden fixture. Run: python -I recompute.py"""
import json, os
from datetime import datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP

DIR = os.path.dirname(os.path.abspath(__file__))
F = json.load(open(os.path.join(DIR, "golden-fixture.json")))
E = F["expected"]
VN = timedelta(hours=7)
ts = lambda s: datetime.fromisoformat(s.replace("Z", "+00:00"))
hu = lambda d, q: d.quantize(Decimal(q), rounding=ROUND_HALF_UP)  # half-up, as ticket-math.ts

def vn_day(s): return (ts(s) + VN).date().isoformat()
def window(d_from, d_to):  # [from 00:00 VN, to+1d 00:00 VN) as UTC instants
    a = datetime.fromisoformat(d_from).replace(tzinfo=timezone.utc) - VN
    return a, datetime.fromisoformat(d_to).replace(tzinfo=timezone.utc) - VN + timedelta(days=1)
def pct(xs, p):  # percentile_cont, linear interpolation
    xs = sorted(xs); k = (len(xs) - 1) * p; f = int(k)
    return xs[f] if f + 1 >= len(xs) else xs[f] + (xs[f + 1] - xs[f]) * (k - f)

bad = []
def check(name, got, want):
    ok = got == want
    print(f"{'OK  ' if ok else 'FAIL'} {name}: got={got} want={want}")
    if not ok: bad.append(name)

price = Decimal(F["price_vnd_per_kg"])
net, amt = {}, {}
for t in F["tickets"]:
    net[t["id"]] = hu(Decimal(t["gross"]) * (1 - Decimal(t["ded"]) / 100), "0.1")
    amt[t["id"]] = int(hu(net[t["id"]] * price, "1"))
check("ticket_amounts_vnd", amt, E["ticket_amounts_vnd"])

# leaf.net_kg / leaf.amount_vnd for the VN day 2026-11-20
a, b = window("2026-11-20", "2026-11-20")
day = [t for t in F["tickets"] if t["status"] == "VALID" and a <= ts(t["at"]) < b]
check("leaf_day_2026-11-20", {"net_kg": str(sum(net[t["id"]] for t in day)), "amount_vnd": sum(amt[t["id"]] for t in day), "tickets": len(day)}, E["leaf_day_2026-11-20"])

# ticket.void_rate for period P1
p = F["period"]; a, b = window(p["date_from"], p["date_to"])
inwin = [t for t in F["tickets"] if a <= ts(t["at"]) < b]
check("ticket_void_rate_period_P1", {"voided": sum(t["status"] == "VOIDED" for t in inwin), "total": len(inwin)}, E["ticket_void_rate_period_P1"])

# closed lines: stored values must equal settleHousehold(leaf - advances + outstanding)
for L in F["lines"]:
    leaf = sum(amt[t["id"]] for t in F["tickets"] if t["line"] == L["id"])
    n = leaf - L["advances_vnd"] + L["outstanding_at_close_vnd"]
    check(f"line {L['id']} payable/debt_out", (max(n, 0), max(-n, 0)), (L["stored_payable_vnd"], L["stored_debt_out_vnd"]))

bal = {h: sum(e["amount_vnd"] for e in F["ledger"] if e["hh"] == h) for h in F["households"]}
unpaid = {h: sum(L["stored_payable_vnd"] for L in F["lines"] if L["hh"] == h and L["paid_at"] is None and L["stored_payable_vnd"] > 0) for h in F["households"]}
closed_unpaid = sum(unpaid.values())
check("payable_closed_unpaid_vnd", closed_unpaid, E["payable_closed_unpaid_vnd"])

# payable.open_total_vnd = closed unpaid + sum over households of settleHousehold on open slips
open_leaf = {h: sum(amt[t["id"]] for t in F["tickets"] if t["hh"] == h and t["status"] == "VALID" and t["line"] is None) for h in F["households"]}
open_adv = {h: sum(x["amount_vnd"] for x in F["open_advances"] if x["hh"] == h) for h in F["households"]}
projected = 0
for h in F["households"]:
    if open_leaf[h] == 0 and open_adv[h] == 0: continue
    projected += max(open_leaf[h] - open_adv[h] + (bal[h] - unpaid[h]), 0)
open_total = closed_unpaid + projected
check("payable_open_total_vnd", open_total, E["payable_open_total_vnd"])
legacy = closed_unpaid + sum(open_leaf.values()) - sum(open_adv.values())
check("payable_board_legacy_vnd", legacy, E["payable_board_legacy_vnd"])
check("payable_board_minus_new_vnd", legacy - open_total, E["payable_board_minus_new_vnd"])
# per-household difference (board counts leaf - advances, new counts max(leaf - advances + outstanding, 0)); both signs must appear
diff = {}
for h in F["households"]:
    if open_leaf[h] == 0 and open_adv[h] == 0: continue
    d = (open_leaf[h] - open_adv[h]) - max(open_leaf[h] - open_adv[h] + (bal[h] - unpaid[h]), 0)
    if d: diff[h] = d
check("payable_board_minus_new_by_household", diff, E["payable_board_minus_new_by_household"])
# parts that add up to the new total: closed unpaid + open leaf - open advances + carried balance + floor adjustment
act = [h for h in F["households"] if open_leaf[h] or open_adv[h]]
carried = sum(bal[h] - unpaid[h] for h in act)
floor_adj = sum(max(-(open_leaf[h] - open_adv[h] + bal[h] - unpaid[h]), 0) for h in act)
parts = {"closed_unpaid": closed_unpaid, "open_leaf": sum(open_leaf.values()), "open_advances": -sum(open_adv.values()), "carried_balance": carried, "floor_adjustment": floor_adj}
check("payable_open_parts_vnd", parts, E["payable_open_parts_vnd"])
check("payable parts add up to total", sum(parts.values()), open_total)

paid = sum(L["stored_payable_vnd"] for L in F["lines"] if L["paid_at"])
check("period_total_payable_vnd", {"all": sum(L["stored_payable_vnd"] for L in F["lines"]), "paid": paid, "unpaid": closed_unpaid}, E["period_total_payable_vnd"])

closed = ts(p["closed_at"])
hrs = [(ts(L["paid_at"]) - closed).total_seconds() / 3600 for L in F["lines"] if L["stored_payable_vnd"] > 0 and L["paid_at"]]
cens = sum(1 for L in F["lines"] if L["stored_payable_vnd"] > 0 and not L["paid_at"])
check("close_to_paid_hours", {"n": len(hrs), "censored": cens, "median": round(pct(hrs, .5), 1), "p90": round(pct(hrs, .9), 1)}, E["close_to_paid_hours"])

# in-system first pass: lines with leaf>0 that pass (b) no VOIDED ticket of the household in window, (c) no ADJUSTMENT after closed_at, (d) paid if payable>0
failed, passed = {}, 0
for L in F["lines"]:
    h = L["hh"]
    if any(t["hh"] == h and t["status"] == "VOIDED" and a <= ts(t["at"]) < b for t in F["tickets"]): failed[L["id"]] = "b"
    elif any(e["hh"] == h and e["type"] == "ADJUSTMENT" and ts(e["created_at"]) > closed for e in F["ledger"]): failed[L["id"]] = "c"
    elif L["stored_payable_vnd"] > 0 and not L["paid_at"]: failed[L["id"]] = "d"
    else: passed += 1
check("line_first_pass", {"passed": passed, "lines": len(F["lines"]), "failed_by": failed}, E["line_first_pass"])
check("northstar", {"status": "na", "reason": "D_ext missing"}, E["northstar"])  # no external ledger in the fixture: never 0, never a rate

# ai.proposal_approval_rate: v1 vs the legacy readers. A10 is per (agent, label); HPDI is pooled over the cooperative.
asof = ts(F["as_of"]); OK = {"approved", "sent_to_staff_app", "executed", "failed"}; DEC = OK | {"rejected"}
keys = sorted({(x["agent"], x["label"]) for x in F["proposals"]})
v1 = {}
a10 = {}
for ag, lb in keys:
    mine = [x for x in F["proposals"] if (x["agent"], x["label"]) == (ag, lb)]
    h = [x for x in mine if x["decided_at"] and x["status"] in DEC and x["channel"] != "autopilot" and ts(x["decided_at"]) >= asof - timedelta(days=28)]
    v1[f"{ag}/{lb}"] = {"approved": sum(x["status"] != "rejected" for x in h), "decided": len(h)} if h else None  # no human decision: missing, not 0
    c = [x for x in mine if x["status"] in DEC and ts(x["created_at"]) >= asof - timedelta(days=28)]
    a10[f"{ag}/{lb}"] = f"{sum(x['status']=='rejected' for x in c)}/{len(c)}"
# HPDI window: start of the VN day 29 days before today's VN day (PrismaHpdiSource.ts:13-14)
hp_from = (asof + VN).replace(hour=0, minute=0, second=0, microsecond=0) - timedelta(days=29) - VN
hp = [x for x in F["proposals"] if x["decided_at"] and x["status"] in DEC and x["channel"] != "autopilot" and ts(x["decided_at"]) >= hp_from]
check("ai_approval", {"v1": v1, "a10_legacy_reject_rate": a10, "hpdi_legacy_approval": f"{sum(x['status']!='rejected' for x in hp)}/{len(hp)}"}, E["ai_approval"])

print("RESULT:", "FAIL " + ", ".join(bad) if bad else "all expected values reproduced")
raise SystemExit(1 if bad else 0)
