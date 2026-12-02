#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Derive the production Keycloak realm from the dev realm: no demo users, secrets and public URLs as ${ENV} placeholders.

Keycloak substitutes ${ENV} in --import-realm files from the container environment (checked on 24.0.5).
Usage: realm-production.py          write docker/keycloak/production/realm-agrimarket.json
       realm-production.py --check  exit 1 when the committed file differs from what this would write
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEV = ROOT / "docker/keycloak/realm-agrimarket.json"
OUT = ROOT / "docker/keycloak/production/realm-agrimarket.json"
WEB_URL = "${AUTH_URL}"  # the public web URL the release stack already reads (docker/.env.local)


def build():
    realm = json.loads(DEV.read_text(encoding="utf-8"))
    realm["users"] = []
    web = next(c for c in realm["clients"] if c["clientId"] == "nextjs-web")
    web["secret"] = "${KEYCLOAK_CLIENT_SECRET}"
    web["redirectUris"] = [f"{WEB_URL}/*"]
    web["webOrigins"] = [WEB_URL]
    web["attributes"]["post.logout.redirect.uris"] = f"{WEB_URL}/login"
    return json.dumps(realm, indent=2, ensure_ascii=False) + "\n"


if __name__ == "__main__":
    text = build()
    if "--check" in sys.argv:
        if not OUT.exists() or OUT.read_text(encoding="utf-8") != text:
            print(f"{OUT.relative_to(ROOT)} is stale: run python3 scripts/realm-production.py", file=sys.stderr)
            sys.exit(1)
    else:
        OUT.parent.mkdir(parents=True, exist_ok=True)
        OUT.write_text(text, encoding="utf-8")
