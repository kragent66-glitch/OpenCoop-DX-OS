-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- The profile of the shrimp cooperative ST, for a database the base seed (apps/web/prisma/seed.ts, demo-cooperatives.ts) has not made it in:
-- make demo-seed-shrimp and the mini-app smoke load it. Re-runnable and no pack. A static test keeps it equal to demo-cooperatives.ts.
insert into htx_profiles (id, htx_code, name, address, contact_phone, crop_types, enabled_packs, updated_at)
  values ('htx_st', 'ST', 'HTX Nuôi Tôm Sóc Trăng', 'Xã Long Phú, Huyện Long Phú, Tỉnh Sóc Trăng', '0900300000', ARRAY['Tôm thẻ chân trắng'], '{}', now())
  on conflict (htx_code) do nothing;
