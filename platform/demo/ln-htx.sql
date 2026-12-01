-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- The profile and the three households of the lychee cooperative LN. It is not in the base seed (apps/web/prisma/seed.ts,
-- demo-cooperatives.ts), so make demo-seed-lychee and the sector smoke load it. Re-runnable and no pack. Household 1 is linked to the
-- account farmer_ln (its id is fixed in docker/keycloak/realm-agrimarket.json and in ./dxos demo accounts); a static test keeps them equal.
insert into htx_profiles (id, htx_code, name, address, contact_phone, crop_types, enabled_packs, updated_at)
  values ('htx_ln', 'LN', 'HTX Vải thiều Lục Ngạn', 'Xã Phượng Sơn, Huyện Lục Ngạn, Tỉnh Bắc Giang', '0900500000', ARRAY['Vải thiều Thanh Hà'], '{}', now())
  on conflict (htx_code) do nothing;
insert into households (id, name, phone, address, keycloak_user_id, htx_profile_id, updated_at)
  select v.id, v.name, v.phone, v.address, v.user_id, p.id, now()
  from (values
    ('hh_ln_1', 'Nguyễn Văn Sơn', '0900500001', 'Thôn Mỹ An, Xã Phượng Sơn, Huyện Lục Ngạn', '6f2c9a10-1b3d-4e5f-8a01-0000000000c1'),
    ('hh_ln_2', 'Lý Thị Hoa', '0900500002', 'Thôn Đồng Mơ, Xã Phượng Sơn, Huyện Lục Ngạn', null),
    ('hh_ln_3', 'Trần Văn Bình', '0900500003', 'Thôn Cổng Bầu, Xã Phượng Sơn, Huyện Lục Ngạn', null)
  ) as v(id, name, phone, address, user_id)
  join htx_profiles p on p.htx_code = 'LN'
  on conflict do nothing;
