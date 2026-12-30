"""The council offices (Chair, Vice Chair, Chair Emeritus) members hold on a date, read from the workspace's
officer terms (CouncilOfficer). This is the same rule the Chamber page shows (frontend covers() in
features/leadership/council-leadership.ts): a term covers a date when its start is unset or on or before it and
its end is unset or on or after it. The Chamber also leaves out members whose dossier is archived; they never
reach this function, since only active members are simulated."""

from datetime import date

from django.db.models import Q
from django.utils import timezone

from council.models import CouncilOfficer


def current_offices(workspace_id, member_ids, on: date | None = None) -> dict[str, list[str]]:
    """{member id: [office title, ...]} for the given members of one workspace, on `on` (today in the server's
    time zone if None). Members holding no office are left out. Titles are as recorded ("Chairwoman"), in the
    order Chair, Vice Chair, Chair Emeritus."""
    on = on or timezone.localdate()
    order = {office: index for index, office in enumerate(CouncilOfficer.Office.values)}
    terms = (
        CouncilOfficer.objects.filter(workspace_id=workspace_id, member_id__in=list(member_ids))
        .filter(Q(start_date__isnull=True) | Q(start_date__lte=on))
        .filter(Q(end_date__isnull=True) | Q(end_date__gte=on))
    )
    offices: dict[str, list[tuple[int, str]]] = {}
    for term in terms:
        offices.setdefault(str(term.member_id), []).append((order.get(term.office, len(order)), term.title))
    return {member_id: [title for _, title in sorted(held)] for member_id, held in offices.items()}
