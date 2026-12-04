from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("simulation", "0002_simulation_run_vote_rules"),
    ]

    operations = [
        migrations.AddField(
            model_name="simulationrun",
            name="attendance",
            field=models.JSONField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name="simulationrun",
            name="analysis",
            field=models.JSONField(blank=True, null=True),
        ),
    ]
