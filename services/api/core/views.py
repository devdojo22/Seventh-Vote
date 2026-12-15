import logging

from django.db import Error as DatabaseLayerError
from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.http import JsonResponse
from django.views.decorators.csrf import csrf_exempt
from rest_framework import exceptions
from rest_framework.decorators import api_view, authentication_classes, permission_classes
from rest_framework.response import Response

logger = logging.getLogger(__name__)


@csrf_exempt
def api_not_found(request, *args, **kwargs):
    """Any /api/ path no route matches, whatever the method: the same JSON body DRF's own 404s get from
    core.exceptions, instead of Django's HTML page. A route, not handler404, because handler404 is skipped
    when DEBUG is on. csrf_exempt so an unknown POST is a 404, not a CSRF 403: nothing happens here."""
    return JsonResponse(
        {"error": str(exceptions.NotFound.default_detail), "code": exceptions.NotFound.default_code}, status=404
    )


def server_error(request, *args, **kwargs):
    """handler500: an unhandled error answers with the API's JSON error body, not Django's HTML page.
    The cause is logged by Django (django.request), never returned. Used only while DEBUG is off."""
    return JsonResponse({"error": str(exceptions.APIException.default_detail), "code": "server_error"}, status=500)


def unapplied_migrations():
    """The migrations this code has that the database has not applied, in the order migrate would apply them."""
    executor = MigrationExecutor(connection)
    return executor.migration_plan(executor.loader.graph.leaf_nodes())


# Once every migration is applied it stays so for this process: a deploy with new migrations starts a new one.
# Saves loading the migration graph on every health poll.
_all_migrations_applied = False


@api_view(["GET"])
@authentication_classes([])
@permission_classes([])
def health(request):
    """Liveness plus database readiness, like the auth service's /auth/health: 200 "ok", or 503 "unavailable"
    when the database cannot be queried or has unapplied migrations (production runs migrate by hand, after a
    backup: until then the endpoints that need the new columns would fail, so the API must not report healthy
    and let the gateway go live). The cause is logged, never returned."""
    global _all_migrations_applied
    try:
        with connection.cursor() as cursor:
            cursor.execute("SELECT 1")
        if not _all_migrations_applied:
            pending = unapplied_migrations()
            if pending:
                names = ", ".join(f"{m.app_label}.{m.name}" for m, _ in pending)
                logger.warning("health check: unapplied migrations (run manage.py migrate): %s", names)
                return Response({"status": "unavailable"}, status=503)
            _all_migrations_applied = True
    except DatabaseLayerError:  # django.db.Error: DatabaseError and InterfaceError ("connection already closed")
        logger.warning("health check: database unreachable", exc_info=True)
        return Response({"status": "unavailable"}, status=503)
    return Response({"status": "ok"})
