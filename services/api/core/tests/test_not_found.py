"""Unmatched /api/ paths answer with the API's JSON error body, not Django's HTML 404 page (core.views.api_not_found)."""

import uuid

from django.test import override_settings
from rest_framework.test import APITestCase

from ai.tests.helpers import caller

NOT_FOUND = {"error": "Not found.", "code": "not_found"}


class ApiNotFoundTests(APITestCase):
    def assertJsonNotFound(self, response):
        self.assertEqual(response.status_code, 404)
        self.assertEqual(response["Content-Type"], "application/json")
        self.assertEqual(response.json(), NOT_FOUND)

    def test_unknown_path_is_a_json_404(self):
        for path in ("/api/does-not-exist", "/api/council/members", "/api/dossiers/x/y/z", "/api/council/"):
            with self.subTest(path=path):
                self.assertJsonNotFound(self.client.get(path))

    def test_malformed_id_is_a_json_404(self):
        self.assertJsonNotFound(self.client.get("/api/simulations/not-a-uuid"))

    def test_any_method_and_no_csrf_403(self):
        client = self.client_class(enforce_csrf_checks=True)
        for method in ("post", "put", "patch", "delete"):
            with self.subTest(method=method):
                self.assertJsonNotFound(getattr(client, method)("/api/does-not-exist", {"a": 1}, format="json"))

    @override_settings(DEBUG=True)
    def test_json_even_with_debug_on(self):
        # Django would show its technical 404 page here; the dev setup runs with DEBUG on.
        self.assertJsonNotFound(self.client.get("/api/does-not-exist"))

    def test_same_body_as_a_404_from_an_existing_route(self):
        self.client.force_authenticate(user=caller())
        drf_404 = self.client.get(f"/api/simulations/{uuid.uuid4()}")
        self.assertEqual(drf_404.status_code, 404)
        self.assertEqual(drf_404.json(), NOT_FOUND)

    def test_existing_routes_are_not_swallowed(self):
        self.assertEqual(self.client.get("/api/health").status_code, 200)
        self.assertEqual(self.client.get("/api/council").json()["code"], "not_authenticated")
        response = self.client.get("/api/admin")
        self.assertEqual(response.status_code, 301, "APPEND_SLASH still redirects to the admin")
        self.assertEqual(response["Location"], "/api/admin/")
