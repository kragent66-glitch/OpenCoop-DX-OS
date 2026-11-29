-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- v2.0 phase 1: industry packs per cooperative. A cooperative created later starts with none; every
-- cooperative that exists now is a tea cooperative and keeps the tea pack. (htx_profiles is already
-- row-audited, so a later change of packs leaves an audit event.)
ALTER TABLE "htx_profiles" ADD COLUMN "enabled_packs" TEXT[] NOT NULL DEFAULT '{}';
UPDATE "htx_profiles" SET "enabled_packs" = '{tea-core}';
