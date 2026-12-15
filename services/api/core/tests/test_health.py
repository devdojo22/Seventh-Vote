"""GET /api/health: 200 while the database answers and is migrated, 503 otherwise (core/views.py)."""

from types import SimpleNamespace
from unittest import mock

from django.db import InterfaceError, OperationalError
from django.test import TestCase
from rest_framework.test import APIClient

URL = "/api/health"


class HealthCheckTests(TestCase):
    def setUp(self):
        self.client = APIClient()

    def test_ok_when_the_database_answers(self):
        response = self.client.get(URL)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"status": "ok"})

    def test_unavailable_when_the_database_does_not_answer(self):
        unreachable = mock.MagicMock()
        unreachable.cursor.side_effect = OperationalError("connection refused: db:5432 password=secret")
        with mock.patch("core.views.connection", unreachable), self.assertLogs("core.views", "WARNING") as logs:
            response = self.client.get(URL)
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json(), {"status": "unavailable"}, "nothing about the cause reaches the caller")
        self.assertIn("database unreachable", logs.output[0])

    def test_unavailable_when_the_connection_was_closed_under_it(self):
        # InterfaceError is not a DatabaseError: a dropped persistent connection must still be a 503, not a 500.
        closed = mock.MagicMock()
        closed.cursor.side_effect = InterfaceError("connection already closed")
        with mock.patch("core.views.connection", closed), self.assertLogs("core.views", "WARNING"):
            response = self.client.get(URL)
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json(), {"status": "unavailable"})

    def test_needs_no_credentials_and_ignores_bad_ones(self):
        response = self.client.get(URL, HTTP_AUTHORIZATION="Bearer not-a-token")
        self.assertEqual(response.status_code, 200)

    def test_only_get_is_allowed(self):
        self.assertEqual(self.client.post(URL).status_code, 405)

    def test_unavailable_while_a_migration_is_unapplied(self):
        # Production runs migrate by hand: until then the gateway (depends_on api: service_healthy) must not start.
        pending = [(SimpleNamespace(app_label="simulation", name="0008_procedural_vote"), False)]
        with mock.patch("core.views._all_migrations_applied", False), mock.patch(
            "core.views.unapplied_migrations", return_value=pending
        ), self.assertLogs("core.views", "WARNING") as logs:
            response = self.client.get(URL)
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json(), {"status": "unavailable"}, "nothing about the cause reaches the caller")
        self.assertIn("simulation.0008_procedural_vote", logs.output[0])

    def test_once_every_migration_is_applied_it_is_not_checked_again(self):
        with mock.patch("core.views._all_migrations_applied", False), mock.patch(
            "core.views.unapplied_migrations", return_value=[]
        ) as check:
            self.assertEqual(self.client.get(URL).status_code, 200)
            self.assertEqual(self.client.get(URL).status_code, 200)
        check.assert_called_once()

    def test_the_test_database_has_every_migration(self):
        from core.views import unapplied_migrations

        self.assertEqual(unapplied_migrations(), [])
