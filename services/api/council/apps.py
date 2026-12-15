from django.apps import AppConfig
from django.db import connections
from django.db.models.signals import pre_migrate


def create_app_schema(using, **kwargs):
    """The API's tables live in the "app" schema (search_path=app,public in settings). Postgres puts new tables
    in the first schema that exists, so without "app" they all land in "public". db/init creates it for the
    local docker database only; a hosted database or the test database does not run that script.
    A pre_migrate hook, not a migration: Django creates its django_migrations table before any migration runs."""
    with connections[using].cursor() as cursor:
        cursor.execute("CREATE SCHEMA IF NOT EXISTS app")


class CouncilConfig(AppConfig):
    name = "council"

    def ready(self):
        pre_migrate.connect(create_app_schema, sender=self)
