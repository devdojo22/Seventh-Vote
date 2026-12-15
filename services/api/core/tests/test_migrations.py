"""M6: the migrations match the models. A model change without its migration would work in tests (which build
the database from the migrations) but not on a deployed database. Building the test database itself is the
fresh-database migrate check; council.tests.test_app_schema checks where its tables land."""

from io import StringIO

from django.core.management import call_command
from django.test import TestCase


class MigrationsTests(TestCase):
    def test_no_model_change_is_missing_a_migration(self):
        out = StringIO()
        try:
            call_command("makemigrations", "--check", "--dry-run", stdout=out, stderr=out)
        except SystemExit:
            self.fail(f"Models changed without a migration (run makemigrations):\n{out.getvalue()}")
