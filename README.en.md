<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
<div align="center">

  <img src="./apps/web/public/icon-192x192.png" alt="OpenCoop DX-OS Logo" width="88" height="88">

  <h1>OpenCoop DX-OS</h1>

  <p><strong>Open-Source Multi-Sector Digital Transformation Operating System for Cooperatives</strong></p>

  <p><em>1 Shared Core (100% OSI) → 3 Horizontal Apps (Coop Law 2023) → 5 Vertical Sector Plugins (Go / Python / Node) · Agentic AI Workshop · Tamper-Evident QR Traceability</em></p>

  <p>
    🇻🇳 <a href="./README.md"><strong>Tiếng Việt</strong></a> ·
    🇬🇧 <strong>English</strong> ·
    🌐 <a href="https://app.ahvlabs.com"><strong>Live Demo</strong></a> ·
    📋 <a href="./docs/judging-guide.md"><strong>Judging &amp; PoF Guide (vi)</strong></a> ·
    🎬 <a href="./docs/demo-and-qa.md"><strong>12-Min Demo &amp; Q&amp;A (vi)</strong></a>
  </p>

  <br>

  [![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=for-the-badge)](./LICENSE)
  [![OSI Core](https://img.shields.io/badge/Core-100%25_OSI_(MIT%2FApache--2.0%2FPostgreSQL)-2E7D32?style=for-the-badge)](./DEPENDENCIES.md)
  [![REUSE 3.3](https://img.shields.io/badge/REUSE-3.3-2E7D32?style=for-the-badge)](./REUSE.toml)
  [![Release](https://img.shields.io/badge/Release-v1.45.0-0D47A1?style=for-the-badge)](./CHANGELOG.md)
  [![Docker Compose](https://img.shields.io/badge/Docker-Compose-2496ED?style=for-the-badge&logo=docker&logoColor=white)](./docker/docker-compose.yml)
  [![SDK](https://img.shields.io/badge/SDK-Go_%7C_Python_%7C_Node-009688?style=for-the-badge)](./platform/cli)

</div>

---

## Live UI Showcase

<table>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/screenshots/web/director-board.png" alt="Cooperative Director Dashboard" />
      <br />
      <sub><strong>Director Board</strong>: daily intake, pricing, receivables &amp; quarantine alerts</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/screenshots/web/app-store.png" alt="Tier-3 App Store" />
      <br />
      <sub><strong>Tier-3 App Store</strong>: install/remove sector mini-apps via <code>app.yaml</code> without editing Core</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/screenshots/web/lot-trace.png" alt="Public QR Traceability Page" />
      <br />
      <sub><strong>Public QR Trace <code>/q/&lt;lot-code&gt;</code></strong>: 4 audit-locked origin &amp; PHI-compliance layers</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/screenshots/web/settlement-slip.png" alt="Member Settlement Slip with VietQR" />
      <br />
      <sub><strong>Member Settlement &amp; VietQR</strong>: append-only ledger deduction and instant payment slip</sub>
    </td>
  </tr>
</table>

---

## 3-Tier Architecture: 1 Core → 3 Horizontal Apps → 5 Vertical Sectors

OpenCoop DX-OS is built for OLP PMNM 2026 (**DX-OS Open-Core** track) under [ADR 0006](./docs/adr/0006-opencoop-multi-coop-agentic-dxos.md). Every vertical sector runs as an isolated mini-app installed via `./dxos install` using `app.yaml` and the multi-language `dxos-cli` SDK (**Go, Python, Node.js**) without modifying the Core.

```mermaid
flowchart TB
    subgraph T1["Tier 1 · Shared Open-Core (100% OSI · isolated by htx_code)"]
        KC["Keycloak 24 (OIDC · Multi-Role)"]
        APISIX["Apache APISIX (Fail-Closed Gateway)"]
        PG["PostgreSQL 16 (core.* + PostGIS + pgvector) + Hasura RLS"]
        BUS["dxos-outbox (Go Event Bus) + audit.events (SHA-256)"]
        IO["SeaweedFS + ClamAV + Mosquitto MQTT / NGSI-LD Telemetry"]
        AI["AI Command Center v2 (Ollama + A7 Intake) + dxos-cli SDK (Go / Python / Node)"]
    end

    subgraph T2["Tier 2 · 3 Horizontal Apps (Vietnam Cooperative Law 2023)"]
        BOOKS["custom-books (No-code dynamic ledgers)"]
        FIN["coop-finance (Cooperative accounting & settlements)"]
        LEDGER["coop-ledger (Append-only member ledger + VietQR)"]
    end

    subgraph T3["Tier 3 · 5 Independent Vertical Sector Plugins (install/remove via ./dxos)"]
        TEA["tea-core + ocop-dossier / tea-cupping / workshop-hygiene (TS / Python)"]
        SHRIMP["shrimp-farm (Go FROM scratch · Coop ST)"]
        LYCHEE["lychee-orchard (Go FROM scratch · Coop LN)"]
        RICE["rice-coop (Go FROM scratch · Coop MX)"]
        DRAGON["dragon-fruit (Go FROM scratch · Coop BT)"]
    end

    T1 --> T2
    T1 --> T3
    T3 -.->|"core.outbox & /api/internal/app-core/*"| T2
```

---

## Licensing Transparency: 100% OSI Core vs Optional Add-ons

- **Project license:** [MIT](./LICENSE) with full [REUSE 3.3](./REUSE.toml) SPDX compliance (`reuse lint` + `gitleaks` enforced in CI).
- **100% OSI Core:** PostgreSQL 16 (PostgreSQL License), PostGIS (GPL-2.0-or-later), pgvector (PostgreSQL License), Keycloak 24, Apache APISIX 3.19, Hasura 2.51, SeaweedFS 4.50 (Apache-2.0), ClamAV (GPL-2.0), Mosquitto (EPL-2.0), Ollama + `qwen2.5:0.5b` (MIT / Apache-2.0), Piper & whisper.cpp (MIT), and custom services `dxos-outbox`, `dxos-agent`, `dxos-telegram`, `dxos-zalo` (MIT).
- **Optional Non-OSI integrations:** `n8n` (Sustainable Use License) and external HTTP LLM providers (Groq, OpenAI, Anthropic) are strictly optional; **OpenCoop DX-OS boots and operates completely without them.** Full inventory: [DEPENDENCIES.md](./DEPENDENCIES.md).

---

## Quickstart & Verification

```bash
# 1. Start the full stack from source (Core + Horizontal Apps + AI + Telemetry)
cp .env.example .env.local
cp docker/.env.local.example docker/.env.local
make platform-up && make web-up

# 2. Seed all 4 independent cooperatives (Tea TC, Shrimp ST, Lychee LN, Rice MX)
make demo-seed && make demo-seed-shrimp && make demo-seed-lychee && make demo-seed-rice
./dxos demo accounts

# 3. Or run prebuilt release images (v1.45.0)
make demo-up OPENTEA_VERSION=1.45.0

# 4. Run headless Core only (no web UI)
make up-headless
```

### Build, Test & Structure Verification

```bash
# Validate repository structure & English kebab-case documentation rules
bash scripts/validate-structure.sh

# Run Core Postgres schema split + rollback + Hasura RLS checks
bash scripts/db-integration.sh

# Run multi-sector acceptance (TC, ST, LN, MX isolation + Go scratch plugins)
bash platform/tests/smoke-sectors.sh

# Test 3-language plugin SDK (Go / Python / Node)
pytest platform/cli/tests/test_sdk.py
```

---

## Key Documentation

- [docs/judging-guide.md](./docs/judging-guide.md) — OLP PMNM 2026 PoF checklist (50 pts) & 4 verifiable DX-OS commands (Vietnamese).
- [docs/demo-and-qa.md](./docs/demo-and-qa.md) — 12-minute single-flow demo script, 3-member ownership map & jury Q&A (Vietnamese).
- [docs/product-roadmap-v2.md](./docs/product-roadmap-v2.md) & [ADR 0006](./docs/adr/0006-opencoop-multi-coop-agentic-dxos.md) — v2.0 Multi-Cooperative Core architecture.
- [CHANGELOG.md](./CHANGELOG.md) — Release history up to `v1.45.0`.
- [CONTRIBUTING.md](./CONTRIBUTING.md) · [SECURITY.md](./SECURITY.md) · [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md).
