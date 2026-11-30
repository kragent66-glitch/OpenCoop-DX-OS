#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
#
# The project site moved to https://opentea.ahvlabs.com (served by nginx on the demo host, built by build-site.sh).
# GitHub Pages keeps only this redirect, so old links (https://maiychrus25.github.io/OpenCoop-DX-OS/<path>) land on the
# same path of the new site. index.html covers the root, 404.html every deeper path GitHub Pages does not have.
set -euo pipefail
OUT="${1:?usage: build-pages-redirect.sh <out dir>}"
TARGET="https://opentea.ahvlabs.com"
mkdir -p "$OUT"
page() {
  cat <<HTML
<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>OpenCoop DX-OS đã chuyển nhà</title>
<link rel="canonical" href="$TARGET/">
<meta name="robots" content="noindex">
<meta http-equiv="refresh" content="0; url=$TARGET/">
<script>
  // Keep the path below /OpenCoop-DX-OS, the query and the fragment.
  location.replace("$TARGET" + location.pathname.replace(/^\/OpenCoop-DX-OS/, "") + location.search + location.hash);
</script>
</head>
<body>
<p>Trang giới thiệu OpenCoop DX-OS đã chuyển sang <a href="$TARGET/">$TARGET</a>. / The OpenCoop DX-OS site moved to <a href="$TARGET/">$TARGET</a>.</p>
</body>
</html>
HTML
}
page > "$OUT/index.html"
page > "$OUT/404.html"
