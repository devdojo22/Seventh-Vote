from datetime import date

from django.utils import timezone
from rest_framework.exceptions import NotFound, ValidationError
from rest_framework.response import Response
from rest_framework.views import APIView

from core.permissions import HasWorkspacePermission
from council.models import Dossier
from crawler.agendas import as_agenda
from crawler.dossiers import agreement, roll_calls
from crawler.models import Document
from crawler.votes import SURNAMES, item_details


class AgendaItemsView(APIView):
    """GET /api/agenda-items[?date=YYYY-MM-DD]: the next meeting's items from that date (default today), each with
    `agenda` ready for the Session form."""

    permission_classes = [HasWorkspacePermission.of("runRehearsals")]

    def get(self, request):
        try:
            day = date.fromisoformat(request.query_params.get("date") or timezone.localdate().isoformat())
        except ValueError:
            raise ValidationError({"date": "Use YYYY-MM-DD."}) from None
        agendas = Document.objects.filter(kind=Document.Kind.AGENDA, date__gte=day).exclude(items=[])
        meeting = agendas.order_by("date").values_list("date", flat=True).first()
        return Response({
            "meetingDate": meeting,
            "items": [
                {
                    "agendaLabel": agenda.title,
                    "number": item["number"],
                    "section": item["section"],
                    "heading": item["heading"],
                    "title": item["title"],
                    "actionRequested": item["action_requested"],
                    "sponsors": item["sponsors"],
                    "committee": item["committee"],
                    "committeeChair": item["committee_chair"],
                    "ordinanceNo": item["ordinance_no"],
                    "reading": item["reading"],
                    "amount": item["amount"],
                    "districts": item["districts"],
                    "sourceUrl": f"{agenda.url}#page={item['page']}",
                    "agenda": as_agenda(item),
                }
                for agenda in agendas.filter(date=meeting).order_by("title")
                for item in agenda.items
            ],
        })


def is_administration(sponsor: str) -> bool:
    return "Administration" in sponsor or "Division" in sponsor  # "The Administration", "The Finance Division"


def vote_numbers(workspace_id, slug: str) -> dict:
    """How often the member voted like each colleague, and yes on the mayor's items, on split roll calls only."""
    calls = roll_calls(Dossier.objects.filter(workspace_id=workspace_id, member__archived_at__isnull=True))
    split = {key: call["casts"] for key, call in calls.items()
             if len(set(call["casts"].values())) > 1 and slug in call["casts"]}

    mayor = [votes[slug] for (_, title, _), votes in split.items()
             if any(map(is_administration, item_details(title.upper())[2]))]
    return {
        "splitVotes": len(split),
        "agreement": agreement(list(split.values()), slug),
        "mayorItems": {"yes": mayor.count("yes"), "of": len(mayor),
                       "share": round(mayor.count("yes") / len(mayor), 2) if mayor else None},
    }


class VoteNumbersView(APIView):
    """GET /api/vote-numbers/{member slug}: counted voting bloc and mayor alignment, shown beside the dossier's own."""

    permission_classes = [HasWorkspacePermission.of("viewDossiers")]

    def get(self, request, slug):
        if slug not in SURNAMES:
            raise NotFound()
        return Response(vote_numbers(request.user.workspace_id, slug))

