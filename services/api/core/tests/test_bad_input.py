"""M6: bad input to the API is a 400 validation_error with the standard error body, never a 500, and saves nothing.
Covers the endpoints whose own tests don't already: council officers, dossier review, and the run history query.
(Dossiers, evidence, simulations and the threshold preview have theirs next to them.)"""

from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APITestCase

from ai.tests.helpers import OTHER_WORKSPACE_ID, caller, make_dossier
from council.models import CouncilOfficer, Member, ReviewStatus

LONG = "x" * 61


class BadInputTestCase(APITestCase):
    def setUp(self):
        self.client.force_authenticate(user=caller())

    def assertBadInput(self, response, field=None):
        self.assertEqual(response.status_code, 400, response.content)
        body = response.json()
        self.assertEqual((body["error"], body["code"]), ("Validation failed", "validation_error"))
        if field:
            self.assertIn(field, body["details"])


class CouncilOfficerBadInputTests(BadInputTestCase):
    def setUp(self):
        super().setUp()
        self.member_id = str(make_dossier().member_id)
        self.valid = {"office": "chair", "memberId": self.member_id, "title": "Chair", "startDate": "2026-01-01",
                      "endDate": "2026-12-31"}

    def post(self, body):
        return self.client.post(reverse("council-officer-list"), body, format="json")

    def test_bad_new_term_is_400_and_saves_nothing(self):
        other_workspace_member = str(make_dossier(workspace_id=OTHER_WORKSPACE_ID).member_id)
        cases = [
            ({}, "office"),
            ({**self.valid, "office": "king"}, "office"),
            ({**self.valid, "memberId": "not-a-uuid"}, "memberId"),
            ({**self.valid, "memberId": "00000000-0000-0000-0000-000000000000"}, "memberId"),
            ({**self.valid, "memberId": other_workspace_member}, "memberId"),
            ({**self.valid, "title": ""}, "title"),
            ({**self.valid, "title": LONG}, "title"),
            ({**self.valid, "startDate": "yesterday"}, "startDate"),
            ({**self.valid, "endDate": "2025-01-01"}, "endDate"),
            ({**self.valid, "sourceUrl": "not a url"}, "sourceUrl"),
        ]
        for body, field in cases:
            with self.subTest(body=body):
                self.assertBadInput(self.post(body), field)
        self.assertFalse(CouncilOfficer.objects.exists())

    def test_overlapping_term_for_the_same_office_is_400(self):
        self.assertEqual(self.post(self.valid).status_code, 201)
        self.assertBadInput(self.post({**self.valid, "startDate": "2026-06-01", "endDate": None}), "startDate")
        self.assertEqual(CouncilOfficer.objects.count(), 1)

    def test_bad_edit_is_400_and_changes_nothing(self):
        term = self.post(self.valid).json()
        url = reverse("council-officer-detail", kwargs={"pk": term["id"]})
        self.assertBadInput(self.client.put(url, {**self.valid, "endDate": "2025-01-01"}, format="json"), "endDate")
        self.assertEqual(str(CouncilOfficer.objects.get().end_date), "2026-12-31")

    def test_archived_holder_is_marked_and_the_term_can_still_be_ended(self):
        term = self.post(self.valid).json()
        self.assertFalse(term["memberArchived"])
        Member.objects.filter(pk=self.member_id).update(archived_at=timezone.now())

        listed = self.client.get(reverse("council-officer-list")).json()
        self.assertEqual([(t["id"], t["memberArchived"]) for t in listed], [(term["id"], True)])

        url = reverse("council-officer-detail", kwargs={"pk": term["id"]})
        response = self.client.put(url, {**self.valid, "endDate": "2026-06-30"}, format="json")
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(str(CouncilOfficer.objects.get().end_date), "2026-06-30")

    def test_an_archived_member_cannot_be_given_a_term(self):
        archived = str(make_dossier().member_id)
        Member.objects.filter(pk=archived).update(archived_at=timezone.now())
        self.assertBadInput(self.post({**self.valid, "memberId": archived}), "memberId")
        term = self.post(self.valid).json()
        url = reverse("council-officer-detail", kwargs={"pk": term["id"]})
        self.assertBadInput(self.client.put(url, {**self.valid, "memberId": archived}, format="json"), "memberId")


class ReviewBadInputTests(BadInputTestCase):
    def test_bad_review_request_is_400_and_changes_nothing(self):
        dossier = make_dossier()
        url = reverse("dossier-review", kwargs={"ref": str(dossier.pk)})
        cases = [
            ({}, "status"),
            ({"status": "published", "versionNo": 1}, "status"),
            ({"status": ReviewStatus.IN_REVIEW}, "versionNo"),
            ({"status": ReviewStatus.IN_REVIEW, "versionNo": 0}, "versionNo"),
            ({"status": ReviewStatus.IN_REVIEW, "versionNo": "one"}, "versionNo"),
            ({"status": ReviewStatus.IN_REVIEW, "versionNo": 1, "note": LONG * 100}, "note"),
        ]
        for body, field in cases:
            with self.subTest(body=body):
                self.assertBadInput(self.client.post(url, body, format="json"), field)
        dossier.current_version.refresh_from_db()
        self.assertEqual(dossier.current_version.status, ReviewStatus.DRAFT)


class RunHistoryBadInputTests(BadInputTestCase):
    def test_bad_query_is_400(self):
        cases = [
            ({"kind": "bogus"}, "kind"),
            ({"limit": "0"}, "limit"),
            ({"limit": "51"}, "limit"),
            ({"limit": "ten"}, "limit"),
            ({"before": "garbage"}, "before"),
            ({"before": "2026-12-01T10:00:00+00:00"}, "before"),  # no run id
            ({"before": "2026-12-01T10:00:00|not-a-uuid"}, "before"),  # no time zone, bad id
        ]
        for query, field in cases:
            with self.subTest(query=query):
                self.assertBadInput(self.client.get(reverse("simulation-create"), query), field)
