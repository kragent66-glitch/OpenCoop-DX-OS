#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
#
# Downloads the model files that are not kept in Git (models.sha256 lists them with their SHA-256) from the
# models-2026.11 release on GitHub, and checks every file:
#   - a file already in place with the pinned hash is kept;
#   - a file in place with another hash is reported and left alone (a model you trained yourself is never overwritten);
#   - a download with another hash is deleted and the script fails.
# Sources and licences: ai-models/ATTRIBUTION.md, REUSE.toml. DXOS_MODELS_BASE_URL points elsewhere (a mirror, tests).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BASE_URL="${DXOS_MODELS_BASE_URL:-https://github.com/maiychrus25/OpenCoop-DX-OS/releases/download/models-2026.11}"

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi
}

failed=0
while read -r want path; do
  [ -n "${path:-}" ] || continue
  file="$ROOT/$path"
  name="$(basename "$path")"
  if [ -f "$file" ]; then
    if [ "$(sha256_of "$file")" = "$want" ]; then
      echo "[OK] $path"
    else
      echo "[KHÁC] $path đã có nhưng SHA-256 khác bản phát hành; giữ nguyên tệp. Xoá nó rồi chạy lại để tải bản chuẩn." >&2
      failed=1
    fi
    continue
  fi
  mkdir -p "$(dirname "$file")"
  echo "[DOWNLOAD] $path"
  if ! curl -fsSL --retry 5 --retry-all-errors --retry-delay 5 -o "$file.part" "$BASE_URL/$name"; then
    rm -f "$file.part"; echo "[LỖI] không tải được $name từ $BASE_URL" >&2; failed=1; continue
  fi
  got="$(sha256_of "$file.part")"
  if [ "$got" != "$want" ]; then
    rm -f "$file.part"; echo "[LỖI] $name có SHA-256 $got, cần $want; đã xoá bản tải về" >&2; failed=1; continue
  fi
  mv "$file.part" "$file"
  echo "[OK] $path"
done < "$ROOT/models.sha256"

[ "$failed" = 0 ] || exit 1
echo "Đủ model. Chạy disease-api và piper bình thường."
