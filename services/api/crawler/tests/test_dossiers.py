"""The votes from the minutes go into the members' dossiers (crawler/dossiers.py)."""

import uuid
from datetime import date
from io import StringIO
from unittest.mock import patch

from django.core.management import call_command
from django.test import TestCase

from council import services
from council.models import Dossier, DossierVersion, ReviewStatus, ReviewStatusChange
from crawler.dossiers import CRAWLER_USER_ID, add_new_votes, add_votes, content_of, likely_duplicates
from crawler.models import Document
from crawler.votes import AMENDMENT, CONSENT, HOLD, MAIN, Motion, RollCall, seats_on

WORKSPACE = uuid.UUID("11111111-1111-4111-8111-111111111111")
PERSON = uuid.UUID("22222222-2222-4222-8222-222222222222")
DAY = date(2025, 10, 21)
GAP = "MLGW positions unverified."
THIRD_READING = ("ORDINANCE ON SIGNS, UP FOR THIRD AND FINAL READING. ORDINANCE NO. 5900 IS SPONSORED BY THE "
                 "ADMINISTRATION.")


def roll_call(order, title, kind=MAIN, no=(), absent=(), special=None):
    casts = {slug: ("none", "absent") if slug in absent else ("no", "") if slug in no else ("yes", "")
             for slug in seats_on(DAY).values()}
    motion = Motion(order=order, page=3, kind=kind, item_numbers=[] if special else [order], title=title,
                    context=f"(Special Item #{special} – {title})" if special else "", result="APPROVED")
    return RollCall(DAY, motion, casts, "https://memphistn.gov/m.pdf#page=3")


class AddVotesTests(TestCase):
    def setUp(self):
        self.dossier = services.create_dossier(
            workspace_id=WORKSPACE, user_id=PERSON, member_data={"slug": "janika-white"},
            content={"name": "Janika White", "data_gaps": [GAP]}, change_note="First version.")
        DossierVersion.objects.filter(dossier=self.dossier).update(status=ReviewStatus.APPROVED)
        self.split = roll_call(1, "RESOLUTION AMENDING THE PARKING RULES.", no=["jeff-warren"])
        self.third = roll_call(2, THIRD_READING)
        self.calls = [
            self.split,
            self.third,
            roll_call(3, "RESOLUTION APPROVING A CONTRACT."),  # unanimous and routine
            roll_call(4, "RESOLUTION HONORING THE CENTRAL HIGH SCHOOL TEAM, UP FOR THIRD AND FINAL READING."),
            roll_call(5, "CONSENT AGENDA", kind=CONSENT, no=["janika-white"]),
            roll_call(6, THIRD_READING, kind=HOLD),  # a unanimous hold
        ]

    def add(self, calls=None):
        lines = []
        done = add_votes(self.calls if calls is None else calls, report=lines.append)
        self.dossier.refresh_from_db()
        return done, lines

    def save_as(self, user_id, records):
        services.save_dossier(dossier=self.dossier, user_id=user_id, member_data={},
                              base_version_no=self.dossier.current_version.version_no,
                              content={"name": "Janika White", "key_records": records}, change_note="Edited.")
        self.dossier.refresh_from_db()

    def titles(self):
        return [record.title for record in self.dossier.current_version.key_records.order_by("position")]

    def test_adds_the_votes_worth_adding_as_a_draft_for_a_person_to_approve(self):
        done, _ = self.add()

        version = self.dossier.current_version
        self.assertTrue(done)
        self.assertEqual((version.version_no, version.status, version.created_by),
                         (2, ReviewStatus.DRAFT, CRAWLER_USER_ID))
        self.assertFalse(ReviewStatusChange.objects.filter(version=version).exists())  # the crawler never approves
        self.assertEqual(version.data_gaps, [GAP])  # a person decides whether votes fill a gap
        # The split vote and the third reading; not the routine or honorary votes, the hold or the consent agenda.
        self.assertEqual(self.titles(), [self.split.motion.title, THIRD_READING])
        split = version.key_records.get(title=self.split.motion.title)
        self.assertEqual((split.record_type, split.outcome, split.date, split.source_url),
                         ("vote", "yes", DAY, "https://memphistn.gov/m.pdf#page=3"))
        self.assertEqual(split.description, "Item #1. Result: APPROVED. Roll call: 12 yes, 1 no (Warren).")

    def test_running_it_twice_changes_nothing(self):
        self.add()
        done, _ = self.add()

        self.assertTrue(done)
        self.assertEqual(self.dossier.current_version.version_no, 2)
        self.assertEqual(len(self.titles()), 2)

    def test_a_vote_a_person_entered_is_not_added_again(self):
        self.save_as(PERSON, [{"title": "Ord. 5900, sign rules (final reading)", "record_type": "vote",
                               "outcome": "yes", "date": DAY, "date_precision": "day"}])
        DossierVersion.objects.filter(dossier=self.dossier).update(status=ReviewStatus.APPROVED)

        self.add()

        self.assertEqual(self.titles(), ["Ord. 5900, sign rules (final reading)", self.split.motion.title])

    def test_a_vote_a_person_entered_with_its_item_number_is_not_added_again(self):
        budget = "MOTIONED TO AMEND THE FY26 OPERATING BUDGET."
        self.save_as(PERSON, [{"title": "Spinosa floor amendment to the budget (Special Item #4), failed",
                               "record_type": "vote", "outcome": "no", "date": DAY, "date_precision": "day"},
                              {"title": "Parking rules resolution", "description": "Item 1 on the agenda; passed.",
                               "record_type": "vote", "outcome": "yes", "date": DAY, "date_precision": "day"}])
        DossierVersion.objects.filter(dossier=self.dossier).update(status=ReviewStatus.APPROVED)

        self.add([self.split, roll_call(8, budget, kind=AMENDMENT, no=["jeff-warren"], special=3),
                  roll_call(9, budget, kind=AMENDMENT, no=["jeff-warren"], special=4)])

        self.assertEqual(len(self.titles()), 3)  # only Special Item #3 is new
        self.assertIn("Special Item #3. ", self.dossier.current_version.key_records.get(title=f"Amendment: {budget}")
                      .description)

    def test_roll_calls_with_one_title_on_one_day_are_all_added(self):
        budget = "MOTIONED TO AMEND THE FY26 OPERATING BUDGET."

        self.add([roll_call(8, budget, kind=AMENDMENT, no=["jeff-warren"], special=3),
                  roll_call(9, budget, kind=AMENDMENT, no=["jeff-warren"], special=4)])

        self.assertEqual(self.titles(), [f"Amendment: {budget}"] * 2)

    def test_an_amendment_and_the_final_vote_on_the_same_ordinance_are_both_added(self):
        amendment = roll_call(7, THIRD_READING, kind=AMENDMENT, no=["jeff-warren"])

        self.add([amendment, self.third])

        self.assertEqual(self.titles(), [f"Amendment: {THIRD_READING}", THIRD_READING])

    def test_a_member_who_did_not_vote_gets_no_record(self):
        self.add([roll_call(1, "RESOLUTION AMENDING THE PARKING RULES.", no=["jeff-warren"], absent=["janika-white"])])

        self.assertEqual(self.dossier.current_version.version_no, 1)

    def test_waits_while_a_persons_draft_is_open(self):
        self.save_as(PERSON, [])

        done, lines = self.add()

        self.assertFalse(done)
        self.assertEqual(self.dossier.current_version.version_no, 2)  # the person's draft, untouched
        self.assertIn("janika-white: 2 new votes wait", lines[0])

    def test_new_votes_go_into_the_crawlers_draft_while_it_is_open(self):
        self.add([self.split])
        first_note = self.dossier.current_version.change_note

        done, _ = self.add([self.third])

        version = self.dossier.current_version
        self.assertTrue(done)
        self.assertEqual((version.version_no, version.status), (3, ReviewStatus.DRAFT))
        self.assertEqual(self.titles(), [self.split.motion.title, THIRD_READING])  # the first draft's vote is kept
        self.assertEqual(version.change_note, f"{first_note} Then 1 more.")

    def test_waits_while_the_crawlers_draft_is_in_review(self):
        self.add([self.split])
        DossierVersion.objects.filter(pk=self.dossier.current_version_id).update(status=ReviewStatus.IN_REVIEW)

        done, lines = self.add([self.third])

        self.assertFalse(done)
        self.assertEqual(self.dossier.current_version.version_no, 2)
        self.assertIn("janika-white: 1 new votes wait", lines[0])

    def test_a_vote_a_person_entered_in_other_words_is_not_added_again(self):
        self.save_as(PERSON, [{"title": "Parking rules change (passed 12-1)", "record_type": "vote", "outcome": "yes",
                               "date": DAY, "date_precision": "day"},
                              {"title": "Sign rules, final reading", "description": "Ordinance 5,900; passed.",
                               "record_type": "vote", "outcome": "yes", "date": DAY, "date_precision": "day"}])
        DossierVersion.objects.filter(dossier=self.dossier).update(status=ReviewStatus.APPROVED)

        self.add([self.split, self.third])

        self.assertEqual(self.dossier.current_version.version_no, 2)  # nothing new: the person's records are kept
        self.assertEqual(self.titles(), ["Parking rules change (passed 12-1)", "Sign rules, final reading"])

    def test_a_vote_that_only_looks_like_one_a_person_entered_is_added(self):
        self.save_as(PERSON, [
            # Same day and vote, one word in common, no tally: a different item.
            {"title": "Contract with a parking vendor", "record_type": "vote", "outcome": "yes", "date": DAY,
             "date_precision": "day"},
            # Same words and tally, but the person names an ordinance this resolution isn't.
            {"title": "Ord. 5953, parking rules for data centers (passed 12-1)", "record_type": "vote",
             "outcome": "yes", "date": DAY, "date_precision": "day"},
            # The same item, but the member voted the other way: the person's record is another vote.
            {"title": "Parking rules change (passed 12-1)", "record_type": "vote", "outcome": "no", "date": DAY,
             "date_precision": "day"}])
        DossierVersion.objects.filter(dossier=self.dossier).update(status=ReviewStatus.APPROVED)

        self.add([self.split])

        self.assertEqual(self.titles()[-1], self.split.motion.title)

    def test_a_vote_a_person_entered_after_the_crawler_is_listed_as_a_likely_duplicate(self):
        self.add([self.split])
        records = content_of(self.dossier.current_version)["key_records"]
        self.save_as(PERSON, records + [{"title": "Parking rules change (passed 12-1)", "record_type": "vote",
                                         "outcome": "yes", "date": DAY, "date_precision": "day"}])
        DossierVersion.objects.filter(dossier=self.dossier).update(status=ReviewStatus.APPROVED)

        pairs = likely_duplicates(Dossier.objects.all())

        self.assertEqual([(slug, entered.title, crawled.title) for slug, entered, crawled in pairs],
                         [("janika-white", "Parking rules change (passed 12-1)", self.split.motion.title)])
        out = StringIO()
        call_command("find_duplicate_votes", stdout=out)
        self.assertIn("1 likely duplicates.", out.getvalue())


class AddNewVotesTests(TestCase):
    def setUp(self):
        self.dossier = services.create_dossier(
            workspace_id=WORKSPACE, user_id=PERSON, member_data={"slug": "janika-white"},
            content={"name": "Janika White"}, change_note="First version.")
        self.minutes = Document.objects.create(date=DAY, kind="minutes", title="Minutes", file_hash="a" * 64,
                                               url="https://memphistn.gov/m.pdf")

    def run_step(self):
        with patch("crawler.dossiers.read_minutes", return_value=[roll_call(1, THIRD_READING)]):
            add_new_votes(report=lambda line: None)
        self.minutes.refresh_from_db()

    def test_the_minutes_stay_unread_while_a_members_votes_wait(self):
        self.run_step()  # version 1 is the person's draft

        self.assertIsNone(self.minutes.read_at)

    def test_the_minutes_are_read_once_every_vote_is_in(self):
        DossierVersion.objects.update(status=ReviewStatus.APPROVED)

        self.run_step()

        self.assertIsNotNone(self.minutes.read_at)
        self.dossier.refresh_from_db()
        self.assertEqual(self.dossier.current_version.key_records.get().title, THIRD_READING)
