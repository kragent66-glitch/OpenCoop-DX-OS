-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- coop-finance 0.2.0 (spec 2026-12-02, section 3.2): a loan contract can be held. While held_at is set no new delivery is
-- written and no waiting delivery is confirmed on it; the accountant or the manager lifts the hold by hand.
ALTER TABLE loan_contracts ADD COLUMN held_at timestamptz NULL;
ALTER TABLE loan_contracts ADD COLUMN held_by text NULL;
