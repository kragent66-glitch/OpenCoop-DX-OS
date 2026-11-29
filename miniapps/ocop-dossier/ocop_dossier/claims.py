# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Claim của người dùng, đọc từ access token mà gateway đã kiểm (spec §6.1). Logic nằm trong app kit (appkit.read_claims).

A token of the dxos-apps-actor client (the web running an approved AI proposal) becomes the approver named in the
X-DXOS-Acting-* headers; those headers are ignored next to any other token.
"""
from ocop_dossier.appkit import ROLES, Claims, read_claims

__all__ = ["ROLES", "Claims", "read_claims"]
