-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- The day a reminder for a stage was sent (notify_stage_due): season-watch suggests a stage until it is set, so a reminder is not
-- repeated on three days in a row. Moving the planned day clears it. Runs with search_path set to the app's schema.

ALTER TABLE stages ADD COLUMN reminded_on date NULL;
