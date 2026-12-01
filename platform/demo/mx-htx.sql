-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- The profile and the three households of the rice cooperative MX. It is not in the base seed (apps/web/prisma/seed.ts,
-- demo-cooperatives.ts), so make demo-seed-rice and the sector smoke load it. Re-runnable and no pack. Household 1 is linked to the
-- account farmer_mx (its id is fixed in docker/keycloak/realm-agrimarket.json and in ./dxos demo accounts); a static test keeps them equal.
insert into htx_profiles (id, htx_code, name, address, contact_phone, crop_types, enabled_packs, updated_at)
  values ('htx_mx', 'MX', 'HTX Lúa Tôm Mỹ Xuyên', 'Xã Tham Đôn, Huyện Mỹ Xuyên, Tỉnh Sóc Trăng', '0900600000', ARRAY['Lúa ST25'], '{}', now())
  on conflict (htx_code) do nothing;
insert into households (id, name, phone, address, keycloak_user_id, htx_profile_id, updated_at)
  select v.id, v.name, v.phone, v.address, v.user_id, p.id, now()
  from (values
    ('hh_mx_1', 'Võ Văn Tâm', '0900600001', 'Ấp Tham Đôn A, Xã Tham Đôn, Huyện Mỹ Xuyên', '6f2c9a10-1b3d-4e5f-8a01-0000000000d1'),
    ('hh_mx_2', 'Lâm Thị Mai', '0900600002', 'Ấp Tham Đôn B, Xã Tham Đôn, Huyện Mỹ Xuyên', null),
    ('hh_mx_3', 'Dương Văn Hải', '0900600003', 'Ấp Tham Đôn C, Xã Tham Đôn, Huyện Mỹ Xuyên', null)
  ) as v(id, name, phone, address, user_id)
  join htx_profiles p on p.htx_code = 'MX'
  on conflict do nothing;
