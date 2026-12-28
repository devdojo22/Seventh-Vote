"""POST /api/simulations and /retry are limited per user (simulation.throttles.SimulationRunThrottle)."""

import uuid

from django.core.cache import cache
from django.test import override_settings
from django.urls import reverse
from rest_framework.test import APITestCase

from ai.tests.helpers import caller


@override_settings(SIMULATION_RUNS_PER_HOUR=2)
class SimulationRateLimitTests(APITestCase):
    def setUp(self):
        cache.clear()
        self.client.force_authenticate(user=caller())

    def post_run(self):
        return self.client.post(reverse("simulation-create"), {}, format="json")

    def test_new_runs_and_retries_share_the_hourly_limit(self):
        # Requests that fail still count: the limit is checked before the body is read.
        self.assertEqual(self.post_run().status_code, 400)
        retry = self.client.post(reverse("simulation-retry", args=[uuid.uuid4()]), {}, format="json")
        self.assertEqual(retry.status_code, 404)
        response = self.post_run()
        self.assertEqual(response.status_code, 429)
        self.assertEqual(response.json()["code"], "throttled")

    def test_reading_runs_is_not_limited(self):
        for _ in range(3):
            self.assertEqual(self.client.get(reverse("simulation-create")).status_code, 200)

    def test_each_user_has_their_own_limit(self):
        self.post_run()
        self.post_run()
        self.client.force_authenticate(user=caller())
        self.assertEqual(self.post_run().status_code, 400)
