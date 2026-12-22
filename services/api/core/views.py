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
    """A JSON 404 for any unknown /api/ path. A route, because handler404 is skipped with DEBUG on.
    csrf_exempt so an unknown POST is a 404, not a CSRF 403."""
    return JsonResponse(
        {"error": str(exceptions.NotFound.default_detail), "code": exceptions.NotFound.default_code}, status=404
    )


def server_error(request, *args, **kwargs):
    """handler500: a JSON 500 instead of Django's HTML page. The cause is logged, never returned."""
    return JsonResponse({"error": str(exceptions.APIException.default_detail), "code": "server_error"}, status=500)


def unapplied_migrations():
    """The migrations the database has not applied yet."""
    executor = MigrationExecutor(connection)
    return executor.migration_plan(executor.loader.graph.leaf_nodes())


# Once all migrations are applied, they stay so for this process; this skips the check on later polls.
_all_migrations_applied = False


@api_view(["GET"])
@authentication_classes([])
@permission_classes([])
def health(request):
    """200 "ok", or 503 "unavailable" when the database can't be queried or has unapplied migrations.
    The cause is logged, never returned."""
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
    except DatabaseLayerError:  # any database error, including a closed connection
        logger.warning("health check: database unreachable", exc_info=True)
        return Response({"status": "unavailable"}, status=503)
    return Response({"status": "ok"})
