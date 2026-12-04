from django.db import migrations, models


def record_certain_sessions(apps, schema_editor):
    """Sets kind = "session" only on runs that can only be council sessions: attendance was recorded (sessions
    since M5), or more than one member answered (a Prep run always pitches one member). Every other run keeps
    kind = NULL, "not recorded": a one-member run can be a Prep run or a one-member session, and a failed run
    doesn't record who was pitched. Nothing else on any run is changed."""
    SimulationRun = apps.get_model("simulation", "SimulationRun")
    sessions = [
        run.pk
        for run in SimulationRun.objects.only("id", "attendance", "answers")
        if run.attendance is not None or len(run.answers or []) > 1
    ]
    SimulationRun.objects.filter(pk__in=sessions).update(kind="session")


class Migration(migrations.Migration):

    dependencies = [
        ("simulation", "0003_simulation_run_analysis"),
    ]

    operations = [
        migrations.AddField(
            model_name="simulationrun",
            name="kind",
            field=models.CharField(
                blank=True,
                choices=[("prep", "1-on-1 Prep"), ("session", "Council session")],
                max_length=10,
                null=True,
            ),
        ),
        migrations.AddIndex(
            model_name="simulationrun",
            index=models.Index(fields=["workspace_id", "kind", "-created_at"], name="sim_run_ws_kind_created_idx"),
        ),
        # Reversing leaves the data alone; removing the field (above, reversed) drops the values.
        migrations.RunPython(record_certain_sessions, migrations.RunPython.noop),
    ]
