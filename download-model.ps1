# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
#
# Windows twin of download-model.sh: downloads the model files listed in models.sha256 from the models-2026.11 release
# and checks each SHA-256. A file in place with the pinned hash is kept; one with another hash is reported and left alone;
# a download with another hash is deleted and the script fails. DXOS_MODELS_BASE_URL points elsewhere (a mirror).
$ErrorActionPreference = "Stop"
$BaseUrl = if ($env:DXOS_MODELS_BASE_URL) { $env:DXOS_MODELS_BASE_URL } else { "https://github.com/maiychrus25/OpenCoop-DX-OS/releases/download/models-2026.11" }
$Failed = $false

foreach ($Line in Get-Content (Join-Path $PSScriptRoot "models.sha256")) {
    if (-not $Line.Trim()) { continue }
    $Want, $Path = $Line -split "\s+", 2
    $File = Join-Path $PSScriptRoot $Path
    $Name = Split-Path $Path -Leaf
    if (Test-Path $File) {
        if ((Get-FileHash -Algorithm SHA256 $File).Hash.ToLower() -eq $Want) {
            Write-Host "[OK] $Path"
        } else {
            Write-Host "[KHÁC] $Path đã có nhưng SHA-256 khác bản phát hành; giữ nguyên tệp. Xoá nó rồi chạy lại để tải bản chuẩn." -ForegroundColor Yellow
            $Failed = $true
        }
        continue
    }
    New-Item -ItemType Directory -Force -Path (Split-Path $File -Parent) | Out-Null
    Write-Host "[DOWNLOAD] $Path"
    $Part = "$File.part"
    try {
        Invoke-WebRequest -Uri "$BaseUrl/$Name" -OutFile $Part
    } catch {
        Remove-Item -Force -ErrorAction SilentlyContinue $Part
        Write-Host "[LỖI] không tải được $Name từ $BaseUrl" -ForegroundColor Red
        $Failed = $true
        continue
    }
    $Got = (Get-FileHash -Algorithm SHA256 $Part).Hash.ToLower()
    if ($Got -ne $Want) {
        Remove-Item -Force $Part
        Write-Host "[LỖI] $Name có SHA-256 $Got, cần $Want; đã xoá bản tải về" -ForegroundColor Red
        $Failed = $true
        continue
    }
    Move-Item -Force $Part $File
    Write-Host "[OK] $Path"
}

if ($Failed) { exit 1 }
Write-Host "Đủ model. Chạy disease-api và piper bình thường."
