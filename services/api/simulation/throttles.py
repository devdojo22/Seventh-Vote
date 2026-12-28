from django.conf import settings
from rest_framework.throttling import SimpleRateThrottle


class SimulationRunThrottle(SimpleRateThrottle):
    """At most SIMULATION_RUNS_PER_HOUR new runs and retries per user, together. GETs are not counted.
    The count is kept in Django's cache, which is per process (each gunicorn worker counts on its own)."""

    def get_rate(self):
        return f"{settings.SIMULATION_RUNS_PER_HOUR}/hour"

    def get_cache_key(self, request, view):
        if request.method != "POST":
            return None
        return f"throttle_simulation_runs_{request.user.user_id}"
