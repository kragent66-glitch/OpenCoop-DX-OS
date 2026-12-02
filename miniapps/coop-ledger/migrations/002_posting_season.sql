-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- coop-ledger 0.2.0: a posting may name the season it belongs to, so the AI can draft a member's settlement from the ledger.
-- Empty means no season (every posting before this one). Never changed afterwards, like the rest of the posting.
ALTER TABLE postings ADD COLUMN season_code text NOT NULL DEFAULT '';
CREATE INDEX postings_season ON postings (htx_code, season_code, household_id) WHERE season_code <> '';
