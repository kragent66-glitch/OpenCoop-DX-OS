-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- Generic foreign-key orphan check over the core, the tea, the four plugin schemas and telemetry: one NOTICE "ORPHANS n rows: ..." per
-- constraint that has child rows without a parent. Run by platform/tests/smoke-demo-data.sh, which fails on that word.
DO $$
DECLARE r record; n bigint; q text; total int := 0;
BEGIN
  FOR r IN
    SELECT c.conname, c.conrelid::regclass AS child, c.confrelid::regclass AS parent,
           array_agg(a.attname ORDER BY k.ord) AS ccols, array_agg(af.attname ORDER BY k.ord) AS pcols
    FROM pg_constraint c
    JOIN LATERAL unnest(c.conkey, c.confkey) WITH ORDINALITY AS k(ck, pk, ord) ON true
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.ck
    JOIN pg_attribute af ON af.attrelid = c.confrelid AND af.attnum = k.pk
    JOIN pg_namespace ns ON ns.oid = (SELECT relnamespace FROM pg_class WHERE oid = c.conrelid)
    WHERE c.contype = 'f' AND ns.nspname IN ('core','app_tea','app_shrimp_farm','app_dragon_fruit','app_lychee_orchard','app_rice_coop','telemetry')
    GROUP BY c.conname, c.conrelid, c.confrelid
  LOOP
    q := format('SELECT count(*) FROM %s ch WHERE %s AND NOT EXISTS (SELECT 1 FROM %s p WHERE %s)', r.child,
      (SELECT string_agg(format('ch.%I IS NOT NULL', x), ' AND ') FROM unnest(r.ccols) x),
      r.parent,
      (SELECT string_agg(format('p.%I = ch.%I', r.pcols[i], r.ccols[i]), ' AND ') FROM generate_subscripts(r.ccols, 1) i));
    EXECUTE q INTO n;
    total := total + 1;
    IF n > 0 THEN RAISE NOTICE 'ORPHANS % rows: % (% -> %)', n, r.conname, r.child, r.parent; END IF;
  END LOOP;
  RAISE NOTICE 'checked % foreign keys', total;
END $$;
