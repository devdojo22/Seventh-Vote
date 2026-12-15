"""An unhandled error is a JSON 500 with no details, not Django's HTML page (core.views.server_error)."""

from unittest import mock

from django.test import TestCase

SERVER_ERROR = {"error": "A server error occurred.", "code": "server_error"}


class ServerErrorTests(TestCase):
    def test_unhandled_error_is_a_json_500(self):
        # The health view catches only database errors, so this one goes up to handler500.
        broken = mock.MagicMock()
        broken.cursor.side_effect = RuntimeError("boom: password=secret")
        client = self.client_class(raise_request_exception=False)
        with mock.patch("core.views.connection", broken), self.assertLogs("django.request", "ERROR") as logs:
            response = client.get("/api/health")
        self.assertEqual(response.status_code, 500)
        self.assertEqual(response["Content-Type"], "application/json")
        self.assertEqual(response.json(), SERVER_ERROR, "nothing about the cause reaches the caller")
        self.assertIn("boom", logs.output[0], "the cause is still logged")
