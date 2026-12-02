# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Pins the Keycloak identity policy in the agrimarket realm import file."""
import json
import unittest
from pathlib import Path

REALM_PATH = Path(__file__).resolve().parents[2] / "docker/keycloak/realm-agrimarket.json"
REALM = json.loads(REALM_PATH.read_text(encoding="utf-8"))
DEMO_USERS = {
    "manager_tc": ("manager", "TC"),
    "officer_tc": ("officer", "TC"),
    "farmer_tc": ("farmer", "TC"),
    "manager_lb": ("manager", "LB"),
    "officer_lb": ("officer", "LB"),
    "farmer_lb": ("farmer", "LB"),
    "manager_st": ("manager", "ST"),
    "officer_st": ("officer", "ST"),
    "farmer_st": ("farmer", "ST"),
    "manager_bt": ("manager", "BT"),
    "officer_bt": ("officer", "BT"),
    "farmer_bt": ("farmer", "BT"),
    "accountant_tc": ("accountant", "TC"),
    "manager_ln": ("manager", "LN"),
    "officer_ln": ("officer", "LN"),
    "farmer_ln": ("farmer", "LN"),
    "manager_mx": ("manager", "MX"),
    "officer_mx": ("officer", "MX"),
    "farmer_mx": ("farmer", "MX"),
    "platform_admin": ("platform_admin", None),
}


def by_key(items, key, value):
    return next(item for item in items if item[key] == value)


class RealmPolicyTest(unittest.TestCase):
    def test_password_grant_disabled_for_web_client(self):
        client = by_key(REALM["clients"], "clientId", "nextjs-web")
        self.assertIs(client["directAccessGrantsEnabled"], False)

    def test_core_scope_has_audience_and_htx_code_mappers(self):
        scope = by_key(REALM.get("clientScopes", []), "name", "dx-os-core")
        self.assertEqual(scope["protocol"], "openid-connect")
        audience = by_key(scope["protocolMappers"], "name", "audience-dx-os-core")
        self.assertEqual(audience["protocolMapper"], "oidc-audience-mapper")
        self.assertEqual(audience["config"]["included.custom.audience"], "dx-os-core")
        self.assertEqual(audience["config"]["access.token.claim"], "true")
        self.assertEqual(audience["config"]["id.token.claim"], "false")
        htx = by_key(scope["protocolMappers"], "name", "htx-code")
        self.assertEqual(htx["protocolMapper"], "oidc-usermodel-attribute-mapper")
        self.assertEqual(htx["config"]["user.attribute"], "htx_code")
        self.assertEqual(htx["config"]["claim.name"], "htx_code")
        self.assertEqual(htx["config"]["jsonType.label"], "String")
        self.assertEqual(htx["config"]["access.token.claim"], "true")
        self.assertEqual(htx["config"]["id.token.claim"], "false")

    def test_web_client_uses_core_scope(self):
        client = by_key(REALM["clients"], "clientId", "nextjs-web")
        self.assertIn("dx-os-core", client.get("defaultClientScopes", []))

    def test_mobile_client_is_public_with_pkce_s256(self):
        client = by_key(REALM["clients"], "clientId", "dxos-mobile")
        self.assertIs(client["publicClient"], True)
        self.assertIs(client["standardFlowEnabled"], True)
        self.assertIs(client["implicitFlowEnabled"], False)
        self.assertNotIn("secret", client)
        self.assertEqual(client["attributes"]["pkce.code.challenge.method"], "S256")
        self.assertEqual(client["redirectUris"], ["vn.opentea.dxos.tour:/oauth2redirect", "vn.opentea.hubmobile:/oauth2redirect"])

    def test_mobile_redirect_uris_are_valid_uris(self):
        # Keycloak refuses the whole realm import ("A redirect URI is not a valid URI") when a scheme has a character
        # RFC 3986 does not allow, such as an underscore. Check every redirect URI of every client the same way.
        import re
        scheme = re.compile(r"^[A-Za-z][A-Za-z0-9+.-]*$")
        for client in REALM["clients"]:
            for uri in client.get("redirectUris", []):
                if uri.startswith("/") or uri == "*":
                    continue
                name = uri.split(":", 1)[0]
                self.assertRegex(name, scheme, f"{client['clientId']}: {uri}")
                self.assertNotRegex(uri, r"\s", f"{client['clientId']}: {uri}")

    def test_mobile_client_has_no_password_grant(self):
        client = by_key(REALM["clients"], "clientId", "dxos-mobile")
        self.assertIs(client["directAccessGrantsEnabled"], False)
        self.assertIs(client.get("serviceAccountsEnabled", False), False)

    def test_mobile_client_uses_the_core_scope_and_roles(self):
        web = by_key(REALM["clients"], "clientId", "nextjs-web")
        client = by_key(REALM["clients"], "clientId", "dxos-mobile")
        self.assertEqual(client["defaultClientScopes"], web["defaultClientScopes"])
        self.assertIn("dx-os-core", client["defaultClientScopes"])
        self.assertIn("roles", client["defaultClientScopes"])
        self.assertNotIn("offline_access", client["defaultClientScopes"])

    def test_demo_users_belong_to_their_cooperative(self):
        for name, (role, code) in DEMO_USERS.items():
            user = by_key(REALM["users"], "username", name)
            self.assertEqual(user.get("realmRoles"), [role], name)
            if code is None:
                # The platform admin belongs to no cooperative.
                self.assertNotIn("htx_code", user.get("attributes", {}), name)
            else:
                self.assertEqual(user.get("attributes", {}).get("htx_code"), [code], name)

    def test_totp_is_optional_for_every_demo_user(self):
        # Nobody is forced to set up TOTP to sign in (S2 spec 4.6); users may still enable it in the account console.
        for user in REALM["users"]:
            self.assertNotIn("CONFIGURE_TOTP", user.get("requiredActions", []), user["username"])

    def test_multi_role_realm_roles_exist_and_none_is_named_admin(self):
        names = {role["name"] for role in REALM["roles"]["realm"]}
        self.assertTrue({"manager", "officer", "accountant", "farmer", "platform_admin"} <= names, names)
        self.assertNotIn("admin", {name.lower() for name in names})

    def test_email_is_not_required_in_the_user_profile(self):
        components = REALM["components"]["org.keycloak.userprofile.UserProfileProvider"]
        profile = json.loads(components[0]["config"]["kc.user.profile.config"][0])
        email = by_key(profile["attributes"], "name", "email")
        self.assertNotIn("required", email)

    def test_rice_demo_users_removed(self):
        names = {user["username"] for user in REALM["users"]}
        self.assertFalse(names & {"manager1", "officer1", "farmer1"}, names)

    def test_no_realm_user_takes_a_smoke_name(self):
        # Smoke tests reset the password and required actions of the smoke_ users they own.
        names = [user["username"] for user in REALM["users"] if user["username"].startswith("smoke_")]
        self.assertEqual(names, [])

    def test_no_realm_role_maps_to_hasura_superuser(self):
        # Hasura treats the role name "admin" as superuser and takes allowed roles from realm_access.roles.
        names = {role["name"].lower() for role in REALM["roles"]["realm"]}
        self.assertFalse(names & {"admin", "hasura-admin"}, names)

    def test_agent_realm_role_exists_and_no_static_service_accounts(self):
        names = {role["name"] for role in REALM["roles"]["realm"]}
        self.assertIn("agent", names)
        for client in REALM["clients"]:
            if client.get("serviceAccountsEnabled"):
                self.assertTrue(client["clientId"].startswith("dxos-agent-") or client["clientId"] in ("dxos-apps-actor", "dxos-web-service"),
                                client["clientId"])

    def test_apps_actor_client_is_a_confidential_service_account_without_roles(self):
        # The web runs an approved app action as the approver with this client's token (M9); the token carries
        # the core audience and no realm roles, so it opens no user or agent route.
        client = by_key(REALM["clients"], "clientId", "dxos-apps-actor")
        self.assertIs(client["publicClient"], False)
        self.assertIs(client["serviceAccountsEnabled"], True)
        for flow in ("standardFlowEnabled", "implicitFlowEnabled", "directAccessGrantsEnabled"):
            self.assertIs(client[flow], False, flow)
        self.assertEqual(client["defaultClientScopes"], ["dx-os-core"])
        self.assertEqual(client["optionalClientScopes"], [])
        self.assertNotIn("secret", client)
        self.assertNotIn("realmRoles", client)
        self.assertNotIn("serviceAccountRoles", client)

    def test_telegram_realm_role_exists_and_only_its_client_may_hold_it(self):
        names = {role["name"] for role in REALM["roles"]["realm"]}
        self.assertIn("telegram", names)
        for client in REALM["clients"]:
            self.assertNotIn("telegram", client.get("defaultRoles", []), client["clientId"])

    def test_staff_sync_realm_role_exists_and_no_client_holds_it_by_default(self):
        names = {role["name"] for role in REALM["roles"]["realm"]}
        self.assertIn("staff-sync", names)
        for client in REALM["clients"]:
            self.assertNotIn("staff-sync", client.get("defaultRoles", []), client["clientId"])

    def test_web_service_realm_role_exists_and_no_client_holds_it_by_default(self):
        names = {role["name"] for role in REALM["roles"]["realm"]}
        self.assertIn("web-service", names)
        for client in REALM["clients"]:
            self.assertNotIn("web-service", client.get("defaultRoles", []), client["clientId"])

    def test_web_service_client_is_a_confidential_service_account_with_the_core_audience(self):
        # The web calls the disease API with this client's token when a farmer sends a photo in chat (issue #80, C3).
        client = by_key(REALM["clients"], "clientId", "dxos-web-service")
        self.assertIs(client["publicClient"], False)
        self.assertIs(client["serviceAccountsEnabled"], True)
        for flow in ("standardFlowEnabled", "implicitFlowEnabled", "directAccessGrantsEnabled"):
            self.assertIs(client[flow], False, flow)
        self.assertEqual(client["defaultClientScopes"], ["roles", "dx-os-core"])
        self.assertEqual(client["optionalClientScopes"], [])
        self.assertNotIn("secret", client)
        self.assertNotIn("serviceAccountRoles", client)

    def test_sso_session_matches_app_session(self):
        self.assertEqual(REALM.get("ssoSessionIdleTimeout"), 28800)
        self.assertEqual(REALM.get("ssoSessionMaxLifespan"), 28800)

    def test_refresh_tokens_are_not_single_use(self):
        # Concurrent requests refresh with the same token; a rotated token would end the session of the loser.
        self.assertFalse(REALM.get("revokeRefreshToken", False))

    def test_otp_policy(self):
        self.assertEqual(REALM.get("otpPolicyType"), "totp")
        self.assertEqual(REALM.get("otpPolicyDigits"), 6)
        self.assertEqual(REALM.get("otpPolicyPeriod"), 30)

    def test_brute_force_protection_is_on(self):
        self.assertIs(REALM.get("bruteForceProtected"), True)
        self.assertIs(REALM.get("permanentLockout"), False)
        self.assertEqual(REALM.get("failureFactor"), 5)
        self.assertEqual(REALM.get("waitIncrementSeconds"), 60)
        self.assertEqual(REALM.get("maxFailureWaitSeconds"), 900)
        self.assertEqual(REALM.get("maxDeltaTimeSeconds"), 43200)

    def test_password_policy_keeps_six_digit_pins(self):
        # Farmers use 6-digit PINs by product decision; weak PINs are refused at registration, not here.
        self.assertEqual(REALM.get("passwordPolicy"), "length(6) and notUsername")

    def test_login_and_admin_events_are_recorded(self):
        self.assertIs(REALM.get("eventsEnabled"), True)
        self.assertEqual(REALM.get("eventsExpiration"), 2592000)
        self.assertIs(REALM.get("adminEventsEnabled"), True)
        self.assertIs(REALM.get("adminEventsDetailsEnabled"), False)

    def test_account_attributes_declared_admin_only(self):
        # Keycloak drops undeclared attributes on Admin API writes, and the web app writes these on every new account.
        components = REALM["components"]["org.keycloak.userprofile.UserProfileProvider"]
        profile = json.loads(components[0]["config"]["kc.user.profile.config"][0])
        for name in ("fullName", "htxId", "phone"):
            attr = by_key(profile["attributes"], "name", name)
            self.assertEqual(attr["permissions"], {"view": ["admin"], "edit": ["admin"]}, name)
            self.assertNotIn("required", attr, name)

    def test_htx_code_declared_admin_only(self):
        components = REALM["components"]["org.keycloak.userprofile.UserProfileProvider"]
        profile = json.loads(components[0]["config"]["kc.user.profile.config"][0])
        self.assertNotIn("unmanagedAttributePolicy", profile)
        names = [a["name"] for a in profile["attributes"]]
        for default in ("username", "email", "firstName", "lastName"):
            self.assertIn(default, names)
        attr = by_key(profile["attributes"], "name", "htx_code")
        self.assertEqual(attr["permissions"]["edit"], ["admin"])
        self.assertEqual(attr["permissions"]["view"], ["admin"])
        self.assertFalse(attr.get("multivalued", False))
        self.assertFalse(attr.get("required"))

    def test_mcp_client_is_public_and_device_grant_only(self):
        client = by_key(REALM["clients"], "clientId", "dxos-mcp")
        self.assertIs(client["publicClient"], True)
        self.assertNotIn("secret", client)
        self.assertEqual(client["attributes"]["oauth2.device.authorization.grant.enabled"], "true")
        self.assertIs(client["standardFlowEnabled"], False)
        self.assertIs(client["directAccessGrantsEnabled"], False)
        self.assertIs(client["serviceAccountsEnabled"], False)
        self.assertEqual(client.get("redirectUris", []), [])

    def test_mcp_client_uses_the_web_scopes_without_offline_access(self):
        web = by_key(REALM["clients"], "clientId", "nextjs-web")
        client = by_key(REALM["clients"], "clientId", "dxos-mcp")
        self.assertEqual(client["defaultClientScopes"], web["defaultClientScopes"])
        self.assertIn("dx-os-core", client["defaultClientScopes"])
        self.assertNotIn("offline_access", client["defaultClientScopes"] + client["optionalClientScopes"])


if __name__ == "__main__":
    unittest.main()
