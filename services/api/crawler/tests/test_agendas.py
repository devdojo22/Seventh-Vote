"""Reading agenda items, on an excerpt laid out as pdftotext -layout gives the Oct 20, 2026 agenda (public record)."""

from datetime import date
from unittest.mock import patch

from django.test import SimpleTestCase, TestCase
from rest_framework.test import APITestCase

from ai.tests.helpers import caller

from crawler.agendas import read_agenda, read_items, read_new_agendas
from crawler.models import Document

OCT_20_2026 = [
    """                                 CONSENT AGENDA
GENERAL ORDINANCES - SECOND READING
9.            ORDINANCE to Adopt Zoning Amendments to the Unified Development Code
Swearengen-   Relative to Data Centers, up for S E C O N D reading. Ordinance No. 5987 is
Washington    sponsored by Councilmembers Warren, Canale, Spinosa, Carlisle, and White.
Chairwoman,
Executive     ACTION REQUESTED: Adopt the Ordinance on Second reading
Session
ZONING ORDINANCES - FIRST READING        (None)
                                                 7
Memphis City Council                                                        October 20, 2026
                                 MLGW FISCAL CONSENT
                             Chair: Pearl Eva Walker, Vice Chair: Philip Spinosa
10.   RESOLUTION awarding Contract No. 12625, Meter Interval Data Analysis to LBMC, PC, in the
      funded amount of $580,539.30.
""",
    """                                  REGULAR AGENDA
DIVISION OF GENERAL SERVICES
11.           RESOLUTION appropria�ng FY27 Alloca�ons in the amount of One Million Five
Smiley        Hundred Thousand Dollars ($1,500,000.00) in CIP project number GS22202 for the
Chairman,     installa�on of replacement chillers. District 7, Super District 8. This Resolu�on is
Public Works, sponsored by the Administra�on.
Solid Waste &
General Services
Commitee      ACTION REQUESTED: Adopt the Resolu�on
""",
]


class ReadItemsTests(SimpleTestCase):
    def test_reads_each_item_with_its_committee_sponsors_and_amount(self):
        ordinance, mlgw, chillers = read_items(OCT_20_2026)

        self.assertEqual((ordinance["number"], ordinance["section"], ordinance["heading"]),
                         (9, "CONSENT AGENDA", "GENERAL ORDINANCES - SECOND READING"))
        self.assertEqual((ordinance["ordinance_no"], ordinance["reading"]), ("5987", "second"))
        self.assertEqual(ordinance["sponsors"], ["Warren", "Canale", "Spinosa", "Carlisle", "White"])
        self.assertEqual((ordinance["committee_chair"], ordinance["committee"]),
                         ("Swearengen-Washington", "Executive Session"))
        self.assertEqual(ordinance["action_requested"], "Adopt the Ordinance on Second reading")
        self.assertNotIn("Washington", ordinance["title"])  # the left column stays out of the item's text

        self.assertEqual((mlgw["section"], mlgw["amount"]), ("MLGW FISCAL CONSENT", "$580,539.30"))

        self.assertEqual((chillers["committee_chair"], chillers["committee"]),
                         ("Smiley", "Public Works, Solid Waste & General Services Committee"))
        self.assertEqual((chillers["amount"], chillers["districts"]), ("$1,500,000.00", "District 7, Super District 8"))
        self.assertEqual(chillers["sponsors"], ["The Administration"])
        self.assertIn("RESOLUTION appropriating FY27 Allocations", chillers["title"])


class ReadAgendaTests(TestCase):
    def setUp(self):
        self.document = Document.objects.create(date=date(2026, 10, 20), kind="agenda", title="Regular Agenda",
                                                url="https://memphistn.gov/a.pdf", file_hash="a" * 64)

    def read(self, pages):
        with patch("crawler.votes.read_pdf", return_value=pages):
            read_agenda(self.document, report=lambda line: None)
        self.document.refresh_from_db()

    def test_saves_the_items_once(self):
        self.read(OCT_20_2026)
        self.assertEqual([item["number"] for item in self.document.items], [9, 10, 11])
        self.assertIsNotNone(self.document.read_at)
        self.assertEqual(self.document.problem, "")

    def test_a_number_above_its_title_and_the_councils_actions_at_the_end(self):  # Aug 20, 2024
        page = """REGULAR AGENDA
1.    RESOLUTION recognizing Robert Knecht. This Resolution is sponsored by Councilman Canale.

2.

RESOLUTION honoring Dantre Harris. This Resolution is sponsored by Councilwoman Logan.

3.

4.

RESOLUTION to accept grant funds.

RESOLUTION accepting a donation.

ACTION TAKEN BY COUNCIL ON THIS DATE
1. Through 4 — Approved
"""
        items = read_items([page])

        # 3 and 4 are stacked above their titles: which is whose is not known, so neither is read.
        self.assertEqual([(item["number"], item["title"]) for item in items], [
            (1, "RESOLUTION recognizing Robert Knecht. This Resolution is sponsored by Councilman Canale."),
            (2, "RESOLUTION honoring Dantre Harris. This Resolution is sponsored by Councilwoman Logan."),
        ])

    def test_a_repeated_item_number_is_flagged_and_nothing_is_saved(self):
        self.read([OCT_20_2026[0], OCT_20_2026[1].replace("11.  ", "10.  ")])
        self.assertEqual(self.document.items, [])
        self.assertIn("not 1, 2, 3", self.document.problem)

    def test_other_files_in_the_agenda_column_are_not_read_as_agendas(self):
        Document.objects.filter(id=self.document.id).update(title="MLG&W Consent Items")
        with patch("crawler.agendas.read_agenda") as read:
            read_new_agendas(report=lambda line: None)
        read.assert_not_called()

    def test_a_missing_item_number_is_flagged(self):
        self.read([OCT_20_2026[0], OCT_20_2026[1].replace("11.  ", "12.  ")])
        self.assertIn("not 1, 2, 3", self.document.problem)

    def test_numbers_stacked_above_their_titles_count_as_seen(self):  # the MLGW consent block, e.g. Oct 1, 2024
        stacked = OCT_20_2026[0].replace("10.   RESOLUTION", "10.\n\n11.\n\nRESOLUTION")
        self.read([stacked, OCT_20_2026[1].replace("11.  ", "12.  ")])
        self.assertEqual([item["number"] for item in self.document.items], [9, 12])
        self.assertEqual(self.document.problem, "")

    def test_an_item_number_typed_with_a_comma_or_nothing_is_read(self):  # Sep 24, 2024 and Jun 24, 2025
        page = """PUBLIC HEARINGS
4,    RESOLUTION approving the appeal of Dr. Sherry Jeffries Compton seeking to overturn the action of the
      Land Use Control Board. The council met on September
10, 2024 to hear it.
73 NOTICES WERE MAILED ON AUGUST 13, 2024
5.    RESOLUTION amending Purchase Order Number 7033750.
6     RESOLUTION awarding Contract No. 12576, MPLS Network Support Services.
"""
        items = read_items([page])
        self.assertEqual([item["number"] for item in items], [4, 5, 6])  # not the date or the notices
        self.assertIn("NOTICES WERE MAILED", items[0]["title"])


MEMBER_LIST = """Memphis City Council                              December 8, 2026
       District 4. Chairwoman Jana Swearengen-Washington
          Super District 9-1. Vice Chairman Chase Carlisle
                       District 1. Rhonda Logan
"""


class MemberListTests(TestCase):
    def agenda(self, day, member_list):
        Document.objects.create(date=day, kind="agenda", title="Regular Agenda", url=f"https://memphistn.gov/{day}.pdf",
                                file_hash=str(day).ljust(64, "a"))
        return [member_list, *OCT_20_2026]

    def test_a_new_chair_on_the_agenda_is_flagged_for_a_person(self):
        pages = {date(2026, 12, 8): self.agenda(date(2026, 12, 8), MEMBER_LIST),
                 date(2027, 1, 12): self.agenda(date(2027, 1, 12), MEMBER_LIST.replace("Chairwoman Jana", "Jana")
                                                .replace("District 1. Rhonda", "District 1. Chairwoman Rhonda"))}
        with patch("crawler.votes.read_pdf", side_effect=lambda pdf: pages[date.fromisoformat(pdf.stem[:10])]):
            read_new_agendas(report=lambda line: None)

        first, second = Document.objects.order_by("date")
        self.assertEqual(first.problem, "")
        self.assertIn("now: District 1: Logan, Chair", second.problem)
        self.assertIn("before: District 4: Swearengen-Washington, Chair", second.problem)

    def test_a_first_name_or_title_written_differently_is_not_a_change(self):  # Sep 10 and Nov 12, 2024
        pages = {date(2026, 12, 8): self.agenda(date(2026, 12, 8), MEMBER_LIST),
                 date(2027, 1, 12): self.agenda(date(2027, 1, 12), MEMBER_LIST.replace("Rhonda", "Rh0nda")
                                                .replace("Chairwoman Jana", "Chairwoman Dr. Jana"))}
        with patch("crawler.votes.read_pdf", side_effect=lambda pdf: pages[date.fromisoformat(pdf.stem[:10])]):
            read_new_agendas(report=lambda line: None)

        self.assertEqual(Document.objects.order_by("date").last().problem, "")


class AgendaItemsViewTests(APITestCase):
    def setUp(self):
        for day in (date(2026, 10, 20), date(2026, 11, 10)):
            Document.objects.create(date=day, kind="agenda", title="Regular Agenda",
                                    url=f"https://memphistn.gov/{day}.pdf", items=read_items(OCT_20_2026))

    def test_lists_the_next_meetings_items_ready_for_a_session(self):
        self.client.force_authenticate(user=caller())
        response = self.client.get("/api/agenda-items", {"date": "2026-10-21"})

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["meetingDate"], date(2026, 11, 10))
        ordinance = response.data["items"][0]
        self.assertEqual(ordinance["sourceUrl"], "https://memphistn.gov/2026-11-10.pdf#page=1")
        self.assertEqual(ordinance["agenda"]["sponsors"], ["Warren", "Canale", "Spinosa", "Carlisle", "White"])
        self.assertEqual(ordinance["agenda"]["context"]["committeeChair"], "Swearengen-Washington")
        self.assertNotIn("The Administration", response.data["items"][2]["agenda"]["sponsors"])  # members only

    def test_needs_the_run_rehearsals_permission(self):
        self.client.force_authenticate(user=caller(runRehearsals=False))
        self.assertEqual(self.client.get("/api/agenda-items").status_code, 403)

