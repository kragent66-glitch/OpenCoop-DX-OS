#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
#
# Reads changed paths on stdin and prints "stack=true" when any of them can change what the stack smokes exercise,
# "stack=false" when every path is documentation, the project site, an n8n workflow export, licence metadata or a
# unit test of the web (the fast jobs still lint, type-check and run the unit tests). An empty list counts as stack.
set -euo pipefail
# docs/templates is data: the PARA seed and the assistant smoke read it, so it counts as stack. So do the web's database
# tests: only the db-integration job runs them.
HEAVY='^(docs/templates/|apps/web/src/__tests__/db/)'
LIGHT='^(docs/|site/|workflows/[^/]+\.json$|LICENSES/|REUSE\.toml$|\.gitleaksignore$|LICENSE$|apps/web/(src/)?__tests__/|[^/]+\.md$|[^ ]*/README\.md$)'
seen=0
while IFS= read -r path; do
  [ -n "$path" ] || continue
  seen=1
  if grep -Eq "$HEAVY" <<<"$path" || ! grep -Eq "$LIGHT" <<<"$path"; then echo "stack=true"; exit 0; fi
done
[ "$seen" = 1 ] && echo "stack=false" || echo "stack=true"
