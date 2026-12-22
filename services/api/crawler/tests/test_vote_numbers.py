"""The numbers counted from the votes in the dossiers: voting bloc and mayor alignment, and prediction test cases."""

import json
import tempfile
import uuid
from datetime import date
from pathlib import Path

from django.core.management import call_command
from rest_framework.test import APITestCase

from ai.tests.helpers import WORKSPACE_ID, caller
from council import services
from council.models import DossierVersion, ReviewStatus
from crawler.dossiers import add_votes, voting_habits
from crawler.models import Document
from crawler.votes import MAIN, SEATS, Motion, RollCall

DAY = date(2026, 10, 20)


class VoteData(APITestCase):
    def setUp(self):
        for slug, surname, *_ in SEATS:
            services.create_dossier(workspace_id=WORKSPACE_ID, user_id=uuid.uuid4(), member_data={"slug": slug},
                                    content={"name": surname}, change_note="First version.")
        DossierVersion.objects.update(status=ReviewStatus.APPROVED)

    def vote(self, order, title, nays=(), abstains=(), day=DAY):
        """The crawler reads a roll call and adds it to the dossiers as drafts, and a person approves them."""
        casts = {slug: ("no" if slug in nays else "abstain" if slug in abstains else "yes", "") for slug, *_ in SEATS}
        motion = Motion(order=order, page=3, kind=MAIN, item_numbers=[order], title=title, context="",
                        result="APPROVED")
        add_votes([RollCall(day, motion, casts, "https://memphistn.gov/m.pdf#page=3")], report=lambda line: None)
        DossierVersion.objects.update(status=ReviewStatus.APPROVED)


class VoteNumbersTests(VoteData):
    def test_counts_split_votes_only(self):
        self.vote(1, "RESOLUTION APPROVING A CONTRACT. THIS RESOLUTION IS SPONSORED BY THE ADMINISTRATION.",
                  nays=["jerri-green"])
        # Unanimous, so it says nothing about blocs (it is in the dossiers as a final vote on a law).
        self.vote(2, "ORDINANCE ON SIGNS, UP FOR THIRD AND FINAL READING. ORDINANCE NO. 5900 IS SPONSORED BY "
                     "COUNCILWOMAN LOGAN.")
        self.vote(3, "RESOLUTION ABOUT PARKS. THIS RESOLUTION IS SPONSORED BY COUNCILMAN WARREN.",
                  nays=["jerri-green", "chase-carlisle"])
        self.client.force_authenticate(user=caller())

        numbers = self.client.get("/api/vote-numbers/chase-carlisle").data

        self.assertEqual(numbers["splitVotes"], 2)
        agreement = {row["member"]: (row["agreed"], row["of"]) for row in numbers["agreement"]}
        self.assertEqual(agreement["jerri-green"], (1, 2))
        self.assertEqual(agreement["rhonda-logan"], (1, 2))
        self.assertEqual(numbers["mayorItems"], {"yes": 1, "of": 1, "share": 1.0})

    def test_another_workspaces_dossiers_are_not_counted(self):
        self.vote(1, "RESOLUTION ABOUT PARKS.", nays=["jerri-green"])
        self.client.force_authenticate(user=caller(workspace_id=str(uuid.uuid4())))

        self.assertEqual(self.client.get("/api/vote-numbers/chase-carlisle").data["splitVotes"], 0)

    def test_an_unknown_member_is_not_found(self):
        self.client.force_authenticate(user=caller())
        self.assertEqual(self.client.get("/api/vote-numbers/someone").status_code, 404)


class VotingHabitTests(VoteData):
    def test_counts_divided_votes_before_the_date(self):
        self.vote(1, "RESOLUTION ABOUT PARKS.", nays=["jerri-green", "chase-carlisle"], day=date(2026, 9, 1))
        self.vote(2, "RESOLUTION ABOUT ROADS.", abstains=["jerri-green"], day=date(2026, 9, 1))  # no one voted no
        self.vote(3, "RESOLUTION ABOUT LIBRARIES.", nays=["jerri-green"], day=date(2026, 9, 15))
        self.vote(4, "RESOLUTION ABOUT POOLS.", nays=["jerri-green"], day=DAY)  # on the day: not before it

        habits = voting_habits(WORKSPACE_ID, before=DAY)

        self.assertEqual(habits["jerri-green"], "On 2 roll calls since January 2024 where the council divided (some "
                                                "yes, some no), voted no on 2 (100%); voted the same way most often "
                                                "as Carlisle (50%).")  # not with members she agreed with under half
        self.assertIn("voted no on 0 (0%)", habits["jeff-warren"])
        self.assertIn("On 3 roll calls", voting_habits(WORKSPACE_ID)["jerri-green"])  # no date: all of them
        self.assertEqual(voting_habits(str(uuid.uuid4())), {})  # another workspace


class MakeTestCasesTests(VoteData):
    def test_a_split_vote_on_an_agenda_item_becomes_a_case_and_its_actual_votes(self):
        item = {"page": 4, "section": "", "heading": "", "action_requested": "", "committee": "", "committee_chair": "",
                "ordinance_no": "", "reading": "", "sponsors": ["The Administration"], "amount": "", "districts": ""}
        Document.objects.create(date=DAY, kind="agenda", title="Regular Agenda", url="https://memphistn.gov/a.pdf",
                                items=[{**item, "number": 1, "title": "RESOLUTION approving a contract with ACME"},
                                       {**item, "number": 2, "title": "ORDINANCE on signs"}])
        self.vote(1, "RESOLUTION APPROVING A CONTRACT WITH ACME", abstains=["janika-white"])
        self.vote(2, "ORDINANCE ON SIGNS, UP FOR THIRD AND FINAL READING.")  # unanimous: no case

        with tempfile.TemporaryDirectory() as folder:
            call_command("make_test_cases", "--out", folder, stdout=open(Path(folder) / "log", "w"))
            cases = list((Path(folder) / "cases").iterdir())
            self.assertEqual([case.name for case in cases], ["memphis-2026-10-20-item-1.json"])
            case = json.loads(cases[0].read_text())
            actual = json.loads((Path(folder) / "actual" / cases[0].name).read_text())

        self.assertEqual(case["agenda"]["title"], "RESOLUTION approving a contract with ACME")
        self.assertNotIn("votes", case)
        self.assertEqual((actual["verified"], actual["votes"]["janika-white"]), (False, "abstain"))
        self.assertEqual(len(actual["votes"]), 13)
        self.assertEqual(actual["source"]["url"], "https://memphistn.gov/m.pdf#page=3")
