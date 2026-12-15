"""M4: per-member failures. A run keeps the answers it got (status "partial") and lists the members without one,
so a retry asks only them. Adds columns only; existing runs keep everything they stored."""

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("simulation", "0004_simulation_run_kind"),
    ]

    operations = [
        migrations.AlterField(
            model_name="simulationrun",
            name="status",
            field=models.CharField(
                choices=[("running", "Running"), ("done", "Done"), ("partial", "Partial"), ("failed", "Failed")],
                default="running",
                max_length=10,
            ),
        ),
        migrations.AddField(
            model_name="simulationrun",
            name="failures",
            field=models.JSONField(blank=True, default=list),
        ),
        migrations.AddField(
            model_name="simulationrun",
            name="action_rule",
            field=models.CharField(blank=True, default="", max_length=200),
            preserve_default=False,
        ),
        migrations.AddField(
            model_name="simulationrun",
            name="updated_at",
            field=models.DateTimeField(auto_now=True, null=True),
        ),
    ]
