#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
# Copy the three repo files the dxos-cli package needs outside the repo into platform/cli/dxos_cli/sdk_data: the manifest
# schema, the app stylesheet and the core version. --check changes nothing and exits 1 naming each copy that differs or is missing.
# Usage: scripts/sdk-sync.sh [--check]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DATA="$ROOT/platform/cli/dxos_cli/sdk_data"

check=0
case "${1:-}" in
  "") ;;
  --check) check=1 ;;
  *) echo "usage: $0 [--check]" >&2; exit 2 ;;
esac

# the version line is the whole core-version.txt, with one trailing newline
version="$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1], encoding="utf-8"))["version"])' "$ROOT/apps/web/package.json")"
versionfile="$(mktemp)"
trap 'rm -f "$versionfile"' EXIT
printf '%s\n' "$version" > "$versionfile"
chmod 644 "$versionfile"  # mktemp makes it 600; the copy keeps the mode

stale=0
# source file : name inside sdk_data
for pair in \
  "$ROOT/platform/apps/manifest.schema.json:manifest.schema.json" \
  "$ROOT/apps/web/public/dxos-app.css:dxos-app.css" \
  "$versionfile:core-version.txt"; do
  source="${pair%%:*}"
  target="$DATA/${pair##*:}"
  if cmp -s "$source" "$target"; then
    continue
  elif [ "$check" = 1 ]; then
    echo "sdk_data copy differs or is missing: platform/cli/dxos_cli/sdk_data/${pair##*:} (run make sdk-sync)" >&2
    stale=1
  else
    mkdir -p "$DATA"
    cp "$source" "$target"
    echo "synced sdk_data/${pair##*:}"
  fi
done
exit "$stale"
