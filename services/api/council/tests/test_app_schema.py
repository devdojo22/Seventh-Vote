"""migrate puts every API table in the "app" schema, even on a database where it did not exist yet
(council.apps.create_app_schema). The test database is such a database: db/init never runs for it."""

from django.db import connection
from django.test import TestCase


class AppSchemaTests(TestCase):
    def test_all_tables_are_in_the_app_schema(self):
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT table_schema, table_name FROM information_schema.tables"
                " WHERE table_schema IN ('app', 'public') AND table_type = 'BASE TABLE'"
            )
            tables = cursor.fetchall()
        self.assertIn(("app", "django_migrations"), tables)
        self.assertIn(("app", "members"), tables)
        self.assertEqual([t for t in tables if t[0] == "public"], [], "no table may land in public")
