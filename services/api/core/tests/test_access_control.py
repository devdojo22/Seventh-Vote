"""M2 access control, through the real AuthServiceJWTAuthentication (no force_authenticate).

Every request carries a real signed access token; the auth service's GET /auth/me/access is faked at urlopen.
  P1  every /api/* endpoint: the right permission or 403, and never another workspace's data
  P2  archived workspace: the auth service gives no workspace, so dossiers and simulations are 403
  P3  removed member: same, on the very next request with the same token
  P5  auth service down or broken: 503, never let through
"""

import io
import json
import time
import uuid
from contextlib import contextmanager
from unittest import mock
from urllib.error import HTTPError, URLError

import jwt
from django.conf import settings
from django.test import override_settings
from django.urls import reverse
from rest_framework.test import APITestCase

from ai.tests.helpers import OTHER_WORKSPACE_ID, fake_claude, make_dossier
from council.models import CouncilOfficer, Dossier
from council.tests.test_review import WORKSPACE_ID
from simulation.models import SimulationRun

ALL_PERMISSIONS = {
    "manageMembers": True,
    "configureWorkspace": True,
    "viewDossiers": True,
    "editDossiers": True,
    "approveDossiers": True,
    "runRehearsals": True,
    "viewResults": True,
}
# The auth service's permissionsFor() for an Affiliate with neither dossier flag.
AFFILIATE_PERMISSIONS = {**ALL_PERMISSIONS, "manageMembers": False, "configureWorkspace": False,
                         "editDossiers": False, "approveDossiers": False}

ANY_UUID = "00000000-0000-4000-8000-000000000000"

# (name, url kwargs, method, permissions any one of which lets the caller in)
ENDPOINTS = [
    ("council", {}, "get", ("viewDossiers",)),
    ("council-officer-list", {}, "get", ("viewDossiers",)),
    ("council-officer-list", {}, "post", ("configureWorkspace",)),
    ("council-officer-detail", {"pk": ANY_UUID}, "get", ("viewDossiers",)),
    ("council-officer-detail", {"pk": ANY_UUID}, "put", ("configureWorkspace",)),
    ("council-officer-detail", {"pk": ANY_UUID}, "delete", ("configureWorkspace",)),
    ("dossier-list", {}, "get", ("viewDossiers",)),
    ("dossier-list", {}, "post", ("editDossiers",)),
    ("dossier-detail", {"ref": "nobody"}, "get", ("viewDossiers",)),
    ("dossier-detail", {"ref": "nobody"}, "put", ("editDossiers",)),
    ("dossier-detail", {"ref": "nobody"}, "delete", ("editDossiers",)),
    ("dossier-restore", {"ref": "nobody"}, "post", ("editDossiers",)),
    ("dossier-archive-history", {"ref": "nobody"}, "get", ("viewDossiers",)),
    ("dossier-versions", {"ref": "nobody"}, "get", ("viewDossiers",)),
    ("dossier-version-detail", {"ref": "nobody", "version_no": 1}, "get", ("viewDossiers",)),
    ("dossier-review", {"ref": "nobody"}, "post", ("editDossiers", "approveDossiers")),
    ("dossier-review-history", {"ref": "nobody"}, "get", ("viewDossiers",)),
    ("dossier-evidence", {"ref": "nobody"}, "get", ("viewDossiers",)),
    ("dossier-evidence-search", {"ref": "nobody"}, "get", ("viewDossiers",)),
    ("simulation-create", {}, "get", ("viewResults",)),
    ("simulation-create", {}, "post", ("runRehearsals",)),
    ("simulation-threshold", {}, "get", ("runRehearsals",)),  # M6
    ("simulation-detail", {"run_id": ANY_UUID}, "get", ("viewResults",)),
    ("simulation-retry", {"run_id": ANY_UUID}, "post", ("runRehearsals",)),
    ("simulation-comparison", {"run_id": ANY_UUID}, "post", ("viewResults",)),
    ("agenda-items", {}, "get", ("runRehearsals",)),  # crawler
    ("vote-numbers", {"slug": "chase-carlisle"}, "get", ("viewDossiers",)),
]


def access_token(user_id, workspace_id, *, role="PRINCIPAL", secret=None, **overrides):
    claims = {
        "sub": user_id,
        "wid": workspace_id,
        "role": role if workspace_id else None,
        "typ": "access",
        "mfa": True,
        "sv": 0,
        "iss": settings.JWT_ISSUER,
        "aud": settings.JWT_AUDIENCE,
        "exp": int(time.time()) + 600,
        **overrides,
    }
    return jwt.encode(claims, secret or settings.JWT_SECRET, algorithm="HS256")


def access_reply(user_id, workspace_id, *, role="PRINCIPAL", permissions=None, super_admin=False):
    """What /auth/me/access answers: no workspace (archived, removed) when workspace_id is None."""
    return {
        "id": user_id,
        "isSuperAdmin": super_admin,
        "activeWorkspaceId": workspace_id,
        "role": role if workspace_id else None,
        "permissions": (permissions or ALL_PERMISSIONS) if workspace_id else None,
        "voteRules": {"bodySize": 13, "majorityThreshold": 7, "quorum": 7} if workspace_id else None,
    }


@contextmanager
def auth_service(reply):
    """Fakes urlopen in core.authentication. reply: a dict (200 JSON), a callable returning one, or an exception."""

    def urlopen(request, timeout):
        assert request.full_url == f"{settings.AUTH_SERVICE_URL}/auth/me/access"
        if isinstance(reply, BaseException):
            raise reply
        body = reply() if callable(reply) else reply
        response = mock.MagicMock()
        response.__enter__.return_value = io.BytesIO(body if isinstance(body, bytes) else json.dumps(body).encode())
        return response

    with mock.patch("core.authentication.urlopen", side_effect=urlopen) as fake:
        yield fake


def http_error(code):
    return HTTPError(f"{settings.AUTH_SERVICE_URL}/auth/me/access", code, "error", {}, io.BytesIO(b"{}"))


class AccessTestCase(APITestCase):
    def setUp(self):
        self.user_id = str(uuid.uuid4())
        self.token = access_token(self.user_id, WORKSPACE_ID)

    def call(self, name, kwargs, method, *, token=None, data=None):
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {token or self.token}")
        return getattr(self.client, method)(reverse(name, kwargs=kwargs), data or {}, format="json")

    def call_as(self, reply, name, kwargs, method, **options):
        with auth_service(reply):
            return self.call(name, kwargs, method, **options)


# --- P1: roles -----------------------------------------------------------------------------------------------

@override_settings(ANTHROPIC_API_KEY="test-key")
class RoleTests(AccessTestCase):
    def test_every_api_route_is_in_this_table(self):
        """A new /api/* route must be added to ENDPOINTS, so it is checked here too."""
        from django.urls import get_resolver

        named = {name for name, *_ in ENDPOINTS}
        api_names = set()
        for pattern in get_resolver().url_patterns:
            if getattr(pattern, "app_name", None) == "admin":
                continue  # Django admin: its own login, not the auth service
            for sub in getattr(pattern, "url_patterns", []):
                if getattr(sub, "name", None):
                    api_names.add(sub.name)
        self.assertGreater(len(api_names), 10)
        self.assertEqual(api_names - named, set())

    def test_no_token_is_401_everywhere(self):
        for name, kwargs, method, _ in ENDPOINTS:
            with self.subTest(f"{method.upper()} {name}"), auth_service({}) as fake:
                self.client.credentials()
                response = getattr(self.client, method)(reverse(name, kwargs=kwargs), {}, format="json")
                self.assertEqual(response.status_code, 401)
                fake.assert_not_called()

    def test_each_permission_is_required(self):
        """Without the endpoint's permission(s): 403. With them: past the permission check."""
        for name, kwargs, method, needed in ENDPOINTS:
            label = f"{method.upper()} {name}"
            missing = {**ALL_PERMISSIONS, **{p: False for p in needed}}
            with self.subTest(label, has_permission=False):
                response = self.call_as(access_reply(self.user_id, WORKSPACE_ID, permissions=missing),
                                        name, kwargs, method)
                self.assertEqual(response.status_code, 403, response.content)
            with self.subTest(label, has_permission=True), fake_claude() as claude:
                response = self.call_as(access_reply(self.user_id, WORKSPACE_ID), name, kwargs, method)
                self.assertNotIn(response.status_code, (401, 403), response.content)
                claude.assert_not_called()

    def test_review_needs_edit_or_approve(self):
        for permissions in ({"editDossiers": True, "approveDossiers": False},
                            {"editDossiers": False, "approveDossiers": True}):
            reply = access_reply(self.user_id, WORKSPACE_ID, permissions={**ALL_PERMISSIONS, **permissions})
            with self.subTest(**permissions):
                response = self.call_as(reply, "dossier-review", {"ref": "nobody"}, "post")
                self.assertNotIn(response.status_code, (401, 403))

    def test_affiliate_without_dossier_flags(self):
        """Reads dossiers and runs rehearsals; cannot write dossiers, review or configure the council."""
        reply = access_reply(self.user_id, WORKSPACE_ID, role="AFFILIATE", permissions=AFFILIATE_PERMISSIONS)
        token = access_token(self.user_id, WORKSPACE_ID, role="AFFILIATE")
        for name, kwargs, method, needed in ENDPOINTS:
            allowed = any(AFFILIATE_PERMISSIONS[p] for p in needed)
            with self.subTest(f"{method.upper()} {name}"), fake_claude():
                response = self.call_as(reply, name, kwargs, method, token=token)
                if allowed:
                    self.assertNotIn(response.status_code, (401, 403), response.content)
                else:
                    self.assertEqual(response.status_code, 403, response.content)

    def test_role_and_permissions_come_from_the_auth_service_not_the_token(self):
        """A token that says PRINCIPAL does not help an Affiliate whose permissions the auth service withholds."""
        reply = access_reply(self.user_id, WORKSPACE_ID, role="AFFILIATE", permissions=AFFILIATE_PERMISSIONS)
        response = self.call_as(reply, "dossier-list", {}, "post",
                                token=access_token(self.user_id, WORKSPACE_ID, role="PRINCIPAL"))
        self.assertEqual(response.status_code, 403)

    def test_forged_or_bad_tokens_never_reach_the_auth_service(self):
        tokens = {
            "wrong secret": access_token(self.user_id, WORKSPACE_ID, secret="not-the-secret-" + "x" * 32),
            "expired": access_token(self.user_id, WORKSPACE_ID, exp=int(time.time()) - 10),
            "refresh token": access_token(self.user_id, WORKSPACE_ID, typ="refresh"),
            "no MFA": access_token(self.user_id, WORKSPACE_ID, mfa=False),
            "unknown role": access_token(self.user_id, WORKSPACE_ID, role="ADMIN"),
            "wrong audience": access_token(self.user_id, WORKSPACE_ID, aud="someone-else"),
            "not a token": "abc.def.ghi",
        }
        for label, token in tokens.items():
            with self.subTest(label), auth_service(access_reply(self.user_id, WORKSPACE_ID)) as fake:
                response = self.call("dossier-list", {}, "get", token=token)
                self.assertEqual(response.status_code, 401)
                fake.assert_not_called()

    def test_auth_service_answering_for_another_user_is_401(self):
        response = self.call_as(access_reply(str(uuid.uuid4()), WORKSPACE_ID), "dossier-list", {}, "get")
        self.assertEqual(response.status_code, 401)

    def test_auth_service_refusing_the_token_is_401(self):
        """e.g. password changed (security version) or account deleted."""
        response = self.call_as(http_error(401), "dossier-list", {}, "get")
        self.assertEqual(response.status_code, 401)


# --- P1: workspace isolation ---------------------------------------------------------------------------------

class WorkspaceIsolationTests(AccessTestCase):
    def setUp(self):
        super().setUp()
        self.mine = make_dossier(slug="my-member")
        self.theirs = make_dossier(workspace_id=OTHER_WORKSPACE_ID, slug="their-member")
        self.their_run = SimulationRun.objects.create(
            workspace_id=OTHER_WORKSPACE_ID, run_by=uuid.uuid4(), agenda={"title": "x"},
            status=SimulationRun.Status.DONE, answers=[], analysis={"rule": {"id": "ordinary"}},
        )
        self.their_officer = CouncilOfficer.objects.create(
            workspace_id=OTHER_WORKSPACE_ID, office="chair", member=self.theirs.member, title="Chair",
            created_by=uuid.uuid4(),
        )
        self.reply = access_reply(self.user_id, WORKSPACE_ID)

    def test_other_workspace_records_are_404_by_slug_and_uuid(self):
        refs = ["their-member", str(self.theirs.pk)]
        for ref in refs:
            for name, kwargs, method in [
                ("dossier-detail", {"ref": ref}, "get"),
                ("dossier-detail", {"ref": ref}, "put"),
                ("dossier-detail", {"ref": ref}, "delete"),
                ("dossier-restore", {"ref": ref}, "post"),
                ("dossier-archive-history", {"ref": ref}, "get"),
                ("dossier-versions", {"ref": ref}, "get"),
                ("dossier-version-detail", {"ref": ref, "version_no": 1}, "get"),
                ("dossier-review", {"ref": ref}, "post"),
                ("dossier-review-history", {"ref": ref}, "get"),
                ("dossier-evidence", {"ref": ref}, "get"),
            ]:
                with self.subTest(f"{method.upper()} {name} {ref}"):
                    data = {"status": "in_review", "versionNo": 1} if name == "dossier-review" else None
                    response = self.call_as(self.reply, name, kwargs, method, data=data)
                    self.assertEqual(response.status_code, 404, response.content)
        # Nothing changed on their side.
        self.assertTrue(Dossier.objects.filter(pk=self.theirs.pk).exists())

    def test_evidence_search_on_their_dossier_is_404(self):
        with auth_service(self.reply), mock.patch("ai.views.find_evidence") as search:
            self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {self.token}")
            url = reverse("dossier-evidence-search", kwargs={"ref": "their-member"})
            response = self.client.get(url, {"q": "data centers"})
        self.assertEqual(response.status_code, 404)
        search.assert_not_called()

    def test_other_workspace_runs_and_officers_are_404(self):
        cases = [
            ("simulation-detail", {"run_id": self.their_run.id}, "get"),
            ("simulation-comparison", {"run_id": self.their_run.id}, "post"),
            ("council-officer-detail", {"pk": self.their_officer.id}, "get"),
            ("council-officer-detail", {"pk": self.their_officer.id}, "put"),
            ("council-officer-detail", {"pk": self.their_officer.id}, "delete"),
        ]
        for name, kwargs, method in cases:
            with self.subTest(f"{method.upper()} {name}"):
                response = self.call_as(self.reply, name, kwargs, method)
                self.assertEqual(response.status_code, 404, response.content)
        self.assertTrue(CouncilOfficer.objects.filter(pk=self.their_officer.pk).exists())

    def test_lists_show_only_my_workspace(self):
        their_ids = {str(self.theirs.pk), str(self.theirs.member_id), str(self.their_run.id),
                     str(self.their_officer.id), "their-member"}
        for name in ("dossier-list", "council", "council-officer-list", "simulation-create"):
            with self.subTest(name):
                response = self.call_as(self.reply, name, {}, "get")
                self.assertEqual(response.status_code, 200, response.content)
                text = response.content.decode()
                for their_id in their_ids:
                    self.assertNotIn(their_id, text)
        self.assertIn("my-member", self.call_as(self.reply, "dossier-list", {}, "get").content.decode())

    def test_client_cannot_choose_the_workspace(self):
        """A workspace named in the query or body is ignored: the auth service's answer decides."""
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {self.token}")
        with auth_service(self.reply):
            for param in ("workspace_id", "workspaceId", "wid", "workspace"):
                response = self.client.get(reverse("dossier-list"), {param: OTHER_WORKSPACE_ID})
                self.assertEqual(response.status_code, 200)
                self.assertNotIn("their-member", response.content.decode())

    def test_token_for_another_workspace_gets_nothing(self):
        """Token says OTHER workspace, auth service says the caller is active in mine: no workspace at all."""
        token = access_token(self.user_id, OTHER_WORKSPACE_ID)
        response = self.call_as(self.reply, "dossier-list", {}, "get", token=token)
        self.assertEqual(response.status_code, 403)


# --- P2 / P3: archived workspace, removed member -------------------------------------------------------------

@override_settings(ANTHROPIC_API_KEY="test-key")
class LostWorkspaceTests(AccessTestCase):
    """For an archived workspace or a removed member the auth service answers activeWorkspaceId: null."""

    def setUp(self):
        super().setUp()
        make_dossier(slug="my-member")
        self.gone = access_reply(self.user_id, None)

    def test_every_endpoint_is_403(self):
        for name, kwargs, method, _ in ENDPOINTS:
            with self.subTest(f"{method.upper()} {name}"), fake_claude() as claude:
                response = self.call_as(self.gone, name, kwargs, method)
                self.assertEqual(response.status_code, 403, response.content)
                claude.assert_not_called()

    def test_no_ai_simulation_is_run_or_saved(self):
        body = {"agenda": {"title": "Moratorium", "description": "A pause."}, "members": ["my-member"]}
        with fake_claude() as claude:
            response = self.call_as(self.gone, "simulation-create", {}, "post", data=body)
        self.assertEqual(response.status_code, 403)
        claude.assert_not_called()
        self.assertFalse(SimulationRun.objects.exists())

    def test_access_ends_on_the_next_request_with_the_same_token(self):
        """Archived or removed between two requests: the first works, the second is 403. No caching."""
        replies = iter([access_reply(self.user_id, WORKSPACE_ID), self.gone])
        with auth_service(lambda: next(replies)) as fake:
            self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {self.token}")
            self.assertEqual(self.client.get(reverse("dossier-detail", kwargs={"ref": "my-member"})).status_code, 200)
            self.assertEqual(self.client.get(reverse("dossier-detail", kwargs={"ref": "my-member"})).status_code, 403)
        self.assertEqual(fake.call_count, 2)

    def test_role_change_takes_effect_on_the_next_request(self):
        """Transfer / demotion: Principal to view-only Affiliate between two requests."""
        replies = iter([
            access_reply(self.user_id, WORKSPACE_ID),
            access_reply(self.user_id, WORKSPACE_ID, role="AFFILIATE", permissions=AFFILIATE_PERMISSIONS),
        ])
        with auth_service(lambda: next(replies)):
            self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {self.token}")
            url = reverse("dossier-detail", kwargs={"ref": "my-member"})
            self.assertNotIn(self.client.put(url, {}, format="json").status_code, (401, 403))
            self.assertEqual(self.client.put(url, {}, format="json").status_code, 403)

    def test_super_admin_without_the_workspace_is_403(self):
        """A super-admin flag alone does not open a workspace (support access is P4, not built)."""
        reply = {**self.gone, "isSuperAdmin": True}
        response = self.call_as(reply, "dossier-list", {}, "get")
        self.assertEqual(response.status_code, 403)


# --- P5: auth service down -----------------------------------------------------------------------------------

@override_settings(ANTHROPIC_API_KEY="test-key")
class AuthServiceDownTests(AccessTestCase):
    FAILURES = {
        "connection refused": URLError(ConnectionRefusedError()),
        "DNS failure": URLError("Name or service not known"),
        "timeout": TimeoutError(),
        "500": http_error(500),
        "502": http_error(502),
        "503": http_error(503),
        "403": http_error(403),
        "not JSON": b"<html>gateway error</html>",
    }

    def setUp(self):
        super().setUp()
        make_dossier(slug="my-member")

    def test_every_endpoint_is_503(self):
        for label, failure in self.FAILURES.items():
            for name, kwargs, method, _ in ENDPOINTS:
                with self.subTest(label, endpoint=f"{method.upper()} {name}"), fake_claude() as c:
                    response = self.call_as(failure, name, kwargs, method)
                    self.assertEqual(response.status_code, 503, response.content)
                    self.assertNotIn("my-member", response.content.decode())
                    c.assert_not_called()

    def test_body_says_why(self):
        response = self.call_as(URLError("down"), "dossier-list", {}, "get")
        self.assertEqual(response.json()["code"], "auth_service_unavailable")

    def test_nothing_is_written_while_it_is_down(self):
        before = Dossier.objects.count()
        body = {"name": "New Member", "profile": "x"}
        response = self.call_as(URLError("down"), "dossier-list", {}, "post", data=body)
        self.assertEqual(response.status_code, 503)
        self.assertEqual(Dossier.objects.count(), before)

    def test_a_reply_missing_fields_gives_no_access(self):
        """A 200 that is not the expected shape (no id) is refused, not treated as allowed."""
        for reply in ({}, {"id": None}, [], "ok"):
            with self.subTest(reply=reply):
                response = self.call_as(reply, "dossier-list", {}, "get")
                self.assertIn(response.status_code, (401, 503), response.content)

    def test_the_request_has_a_timeout(self):
        with auth_service(access_reply(self.user_id, WORKSPACE_ID)) as fake:
            self.call("dossier-list", {}, "get")
        self.assertGreater(fake.call_args.kwargs["timeout"], 0)
