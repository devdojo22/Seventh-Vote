"""Simulation errors, in the API's standard body {"error", "code", "details"?}."""

from rest_framework import status
from rest_framework.exceptions import APIException

from ai.llm import AI_CREDITS_EXHAUSTED


class LlmNotConfigured(APIException):
    """503: the server has no ANTHROPIC_API_KEY."""

    status_code = status.HTTP_503_SERVICE_UNAVAILABLE
    default_detail = "AI simulation is not set up on this server."
    default_code = "llm_not_configured"


class SimulationFailed(APIException):
    """502: the run failed (no member answered, or the vote can't be counted).
    The failed run is saved; its id is in `details`."""

    status_code = status.HTTP_502_BAD_GATEWAY
    default_detail = "The AI simulation failed. Try again."
    default_code = "simulation_failed"

    def __init__(self, run):
        super().__init__(run.error or None)
        self.details = {"runId": str(run.id)}


class AiCreditsExhausted(SimulationFailed):
    """503: the Anthropic account is out of credits or at its spend limit."""

    status_code = status.HTTP_503_SERVICE_UNAVAILABLE
    default_code = AI_CREDITS_EXHAUSTED


class RetryNotAvailable(APIException):
    """409: a retry can't help, or one is already running."""

    status_code = status.HTTP_409_CONFLICT
    default_detail = "This run has no failed members to retry."
    default_code = "retry_not_available"


def run_failed(run):
    """The error to raise for a failed run."""
    if getattr(run, "failure_code", None) == AI_CREDITS_EXHAUSTED:
        return AiCreditsExhausted(run)
    return SimulationFailed(run)
