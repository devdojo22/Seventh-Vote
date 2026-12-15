"""M4/05: simulation errors, in the API's standard body {"error", "code", "details"?} (core.exceptions)."""

from rest_framework import status
from rest_framework.exceptions import APIException

from ai.llm import AI_CREDITS_EXHAUSTED


class LlmNotConfigured(APIException):
    """503: the server has no ANTHROPIC_API_KEY."""

    status_code = status.HTTP_503_SERVICE_UNAVAILABLE
    default_detail = "AI simulation is not set up on this server."
    default_code = "llm_not_configured"


class SimulationFailed(APIException):
    """502: Claude did not answer for every member. The failed run is saved; its id is in `details`.
    The message is the run's error, which ai.llm.failure_reason keeps free of internal details."""

    status_code = status.HTTP_502_BAD_GATEWAY
    default_detail = "The AI simulation failed. Try again."
    default_code = "simulation_failed"

    def __init__(self, run):
        super().__init__(run.error or None)
        self.details = {"runId": str(run.id)}


class AiCreditsExhausted(SimulationFailed):
    """503: the Anthropic account is out of credits or at its spend limit (ai.llm.out_of_credits). The message
    names the support email; trying again won't help until credits are added."""

    status_code = status.HTTP_503_SERVICE_UNAVAILABLE
    default_code = AI_CREDITS_EXHAUSTED


class RetryNotAvailable(APIException):
    """409: the run has no failed members to ask again, or a retry of it is already running."""

    status_code = status.HTTP_409_CONFLICT
    default_detail = "This run has no failed members to retry."
    default_code = "retry_not_available"


def run_failed(run):
    """The error for a failed run: AiCreditsExhausted when it ran out of credits, else SimulationFailed."""
    if getattr(run, "failure_code", None) == AI_CREDITS_EXHAUSTED:
        return AiCreditsExhausted(run)
    return SimulationFailed(run)
