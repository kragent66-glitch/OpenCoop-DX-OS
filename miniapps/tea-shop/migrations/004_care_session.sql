-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- Runs as role app_tea_shop with search_path app_tea_shop (dxos install, one transaction).
-- The care chat (a session id of the core) an order came from: it travels in the shop link the AI sent and goes back
-- out only in the order.delivered event, so the cooperative can ask the customer how it went. Never shown to anyone.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS care_session_id uuid;
