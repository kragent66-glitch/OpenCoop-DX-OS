# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Pins the production Keycloak realm: no demo users, no shipped secret, no localhost redirects."""
import json
import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DEV = json.loads((ROOT / "docker/keycloak/realm-agrimarket.json").read_text(encoding="utf-8"))
PROD = json.loads((ROOT / "docker/keycloak/production/realm-agrimarket.json").read_text(encoding="utf-8"))
POLICY_KEYS = [
    "bruteForceProtected", "permanentLockout", "failureFactor", "waitIncrementSeconds", "maxFailureWaitSeconds",
    "maxDeltaTimeSeconds", "passwordPolicy", "eventsEnabled", "eventsExpiration", "adminEventsEnabled",
    "adminEventsDetailsEnabled",
]


def web_client(realm):
    return next(c for c in realm["clients"] if c["clientId"] == "nextjs-web")


class ProductionRealmTest(unittest.TestCase):
    def test_production_realm_has_no_users(self):
        self.assertEqual(PROD["users"], [])

    def test_production_client_secret_is_a_placeholder(self):
        self.assertEqual(web_client(PROD)["secret"], "${KEYCLOAK_CLIENT_SECRET}")

    def test_production_redirects_use_the_public_url(self):
        client = web_client(PROD)
        self.assertNotIn("localhost", json.dumps([client["redirectUris"], client["webOrigins"], client.get("rootUrl", "")]))
        self.assertIn("${AUTH_URL}/*", client["redirectUris"])
        self.assertEqual(client["webOrigins"], ["${AUTH_URL}"])
        self.assertNotIn("localhost", json.dumps(client["attributes"]))

    def test_production_keeps_policies(self):
        for key in POLICY_KEYS:
            self.assertIn(key, PROD)
            self.assertEqual(PROD[key], DEV[key], key)

    def test_production_realm_is_in_sync(self):
        done = subprocess.run([sys.executable, str(ROOT / "scripts/realm-production.py"), "--check"], capture_output=True, text=True)
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)


if __name__ == "__main__":
    unittest.main()
