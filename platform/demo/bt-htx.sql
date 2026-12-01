-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- The profile of the dragon fruit cooperative BT, for a database the base seed (apps/web/prisma/seed.ts, demo-cooperatives.ts) has not made it in:
-- make demo-seed-dragon-fruit loads it. Re-runnable and no pack. A static test keeps it equal to demo-cooperatives.ts.
insert into htx_profiles (id, htx_code, name, address, contact_phone, crop_types, enabled_packs, updated_at)
  values ('htx_bt', 'BT', 'HTX Thanh Long Hàm Thuận Nam', 'Xã Hàm Minh, Huyện Hàm Thuận Nam, Tỉnh Bình Thuận', '0900400000', ARRAY['Thanh long ruột trắng'], '{}', now())
  on conflict (htx_code) do nothing;
