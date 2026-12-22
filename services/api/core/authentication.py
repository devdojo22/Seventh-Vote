import json
import uuid
from dataclasses import dataclass, field
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

import jwt
from django.conf import settings
from rest_framework import status
from rest_framework.authentication import BaseAuthentication, get_authorization_header
from rest_framework.exceptions import APIException, AuthenticationFailed


ROLES = {"PRINCIPAL", "AFFILIATE"}
AUTH_ACCESS_TIMEOUT_SECONDS = 5


class AuthServiceUnavailable(APIException):
    status_code = status.HTTP_503_SERVICE_UNAVAILABLE
    default_detail = "Authentication service unavailable."
    default_code = "auth_service_unavailable"


@dataclass(frozen=True)
class AuthenticatedPrincipal:
    """The caller, as the auth service's database says now: never the role or workspace claims of the token."""

    user_id: str
    is_super_admin: bool
    workspace_id: str | None
    role: str | None
    permissions: dict[str, bool] | None = field(default=None)
    # The workspace's vote rules (see _vote_rules); None until its Principal sets them.
    vote_rules: dict | None = field(default=None)
    is_authenticated = True


VOTE_RULE_KEYS = ("bodySize", "majorityThreshold", "quorum")
# The auth service's RecusalMode and TieBreak; the first of each is its column default.
RECUSAL_MODES = ("excluded", "present")
TIE_BREAKS = ("fails", "chair", "passes")


def _positive_int(n) -> bool:
    # bool is an int in Python, so it is ruled out.
    return isinstance(n, int) and not isinstance(n, bool) and n >= 1


def _threshold(value) -> dict | None:
    """One action's threshold (the auth service's VoteThreshold), or None if it is not one of the four shapes."""
    if not isinstance(value, dict):
        return None
    kind = value.get("type")
    if kind == "count" and _positive_int(value.get("needed")):
        return {"type": "count", "needed": value["needed"]}
    if kind == "fraction":
        top, bottom, of = value.get("numerator"), value.get("denominator"), value.get("of")
        if _positive_int(top) and _positive_int(bottom) and top <= bottom and of in ("seats", "present"):
            return {"type": "fraction", "numerator": top, "denominator": bottom, "of": of}
        return None
    if kind in ("present_majority", "consent"):
        return {"type": kind}
    return None


def _action_rule(value) -> dict | None:
    """One action type's rule with only the known fields, or None if it is malformed."""
    if not isinstance(value, dict):
        return None
    threshold = _threshold(value.get("threshold"))
    action_id, label = value.get("id"), value.get("label")
    if threshold is None or not isinstance(action_id, str) or not action_id or action_id == "ordinary":
        return None
    if not isinstance(label, str) or not label:
        return None
    note = value.get("note")
    return {
        "id": action_id,
        "label": label,
        "threshold": threshold,
        "note": note if isinstance(note, str) else "",
        "verified": value.get("verified") is not False,
    }


def _vote_rules(value) -> dict | None:
    """The vote rules from /auth/me/access, or None if unset or the three numbers are wrong.
    A bad or repeated action is dropped; an unknown recusal or tie-break becomes its default."""
    if not isinstance(value, dict):
        return None
    rules = {key: value.get(key) for key in VOTE_RULE_KEYS}
    if not all(_positive_int(n) for n in rules.values()):
        return None
    actions = value.get("actions")
    rules["actions"] = []
    for action in actions if isinstance(actions, list) else []:
        rule = _action_rule(action)
        if rule is not None and rule["id"] not in {a["id"] for a in rules["actions"]}:
            rules["actions"].append(rule)
    rules["recusal"] = value.get("recusal") if value.get("recusal") in RECUSAL_MODES else RECUSAL_MODES[0]
    rules["tieBreak"] = value.get("tieBreak") if value.get("tieBreak") in TIE_BREAKS else TIE_BREAKS[0]
    return rules


def _is_uuid(value) -> bool:
    if not isinstance(value, str):
        return False
    try:
        uuid.UUID(value)
    except ValueError:
        return False
    return True


def _verified_claims(token: str) -> dict:
    """Signature, expiry, issuer, audience and claim shapes; every failure is the same 401."""
    try:
        claims = jwt.decode(
            token,
            settings.JWT_SECRET,
            algorithms=["HS256"],
            issuer=settings.JWT_ISSUER,
            audience=settings.JWT_AUDIENCE,
            options={"require": ["exp", "iss", "aud", "sub"]},
        )
    except jwt.InvalidTokenError:
        raise AuthenticationFailed("Invalid or expired token")
    sv = claims.get("sv")
    valid = (
        claims.get("typ") == "access"
        and claims.get("mfa") is True
        and _is_uuid(claims.get("sub"))
        and (claims.get("wid") is None or _is_uuid(claims.get("wid")))
        and (claims.get("role") is None or claims.get("role") in ROLES)
        and isinstance(sv, int)  # a whole number of 0 or more, not a bool
        and not isinstance(sv, bool)
        and sv >= 0
    )
    if not valid:
        raise AuthenticationFailed("Invalid or expired token")
    return claims


def _current_access(token: str) -> dict:
    """GET /auth/me/access with the caller's token: the auth service checks it is still current and returns the
    caller's access from its database. Its 401 is our 401."""
    request = Request(
        f"{settings.AUTH_SERVICE_URL}/auth/me/access",
        headers={"Authorization": f"Bearer {token}", "Accept": "application/json"},
    )
    try:
        with urlopen(request, timeout=AUTH_ACCESS_TIMEOUT_SECONDS) as response:
            account = json.load(response)
    except HTTPError as error:
        if error.code == status.HTTP_401_UNAUTHORIZED:
            raise AuthenticationFailed("Invalid or expired token")
        raise AuthServiceUnavailable()
    except (URLError, TimeoutError, ValueError):
        raise AuthServiceUnavailable()
    if not isinstance(account, dict):
        raise AuthServiceUnavailable()
    return account


class AuthServiceJWTAuthentication(BaseAuthentication):
    """Checks the token locally (so forged tokens never reach the auth service), then asks the auth service who
    the caller is now, on every request: a password, role or membership change applies at once.
    Returns (AuthenticatedPrincipal, claims)."""

    keyword = b"bearer"

    def authenticate(self, request):
        parts = get_authorization_header(request).split()
        if not parts or parts[0].lower() != self.keyword:
            return None
        if len(parts) != 2:
            raise AuthenticationFailed("Invalid or expired token")
        token = parts[1].decode("ascii", errors="replace")

        claims = _verified_claims(token)
        account = _current_access(token)
        if account.get("id") != claims["sub"]:
            raise AuthenticationFailed("Invalid or expired token")

        workspace_id = account.get("activeWorkspaceId")
        # Only the token's own workspace, and only while the membership still exists.
        same_workspace = workspace_id == claims.get("wid")
        principal = AuthenticatedPrincipal(
            user_id=claims["sub"],
            is_super_admin=account.get("isSuperAdmin") is True,
            workspace_id=workspace_id if same_workspace else None,
            role=account.get("role") if same_workspace else None,
            permissions=account.get("permissions") if same_workspace else None,
            vote_rules=_vote_rules(account.get("voteRules")) if same_workspace else None,
        )
        return principal, claims

    def authenticate_header(self, request):
        return "Bearer"
