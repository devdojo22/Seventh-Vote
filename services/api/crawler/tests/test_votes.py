"""Reading votes out of the minutes, on excerpts copied from real council minutes (public record)."""

from datetime import date
from unittest.mock import patch

from django.test import SimpleTestCase, TestCase

from crawler.models import Document
from crawler.votes import (AMENDMENT, CONSENT, HOLD, MAIN, MINUTES_APPROVAL, check_motion, count_motion_lines,
                           item_details, read_minutes, read_motions)

# Oct 21, 2025, pp. 8027-8029: a consent agenda, then a vote with a recusal.
OCT_21_2025 = [
    """                                                                                          8027
October 21, 2025

CONSENT AGENDA - Items #2 - #6, and #38 were acted upon by one motion.

2. RESOLUTION APPROVING THE ENGINEERING PLANS FOR 1870 COVINGTON PIKE AND ACCEPTING
   BOND AS SECURITY. (REQUEST FOR SAME NIGHT MINUTES)

APPROVED

38. ORDINANCE TO AMEND THE CODE OF ORDINANCES OF MEMPHIS, TENNESSEE
     REGARDING THE SMALL BUSINESS ENTERPRISE OPPORTUNITY PROGRAM, UP FOR F I R S T
     READING. ORDINANCE NO. 5959 IS SPONSORED BY THE ADMINISTRATION.

APPROVED

ROLL CALL CONSENT AGENDA ITEMS:

MOTION:   Swearengen-Washington
SECOND:   Spinosa
AYES:     Carlisle, Cooper-Sutton, Easter-Thomas, Ford, Green, Logan, Spinosa,
          Swearengen-Washington, Walker, Warren, and Chairman Canale.
          Smiley and White did not cast a vote.

APPROVED
""",
    """                                                                                          8029
October 21, 2025

25. JOINT ORDINANCE AMENDING THE 2021 MEMPHIS AND SHELBY COUNTY BUILDING
     CODE SO AS TO AMEND STORM SHELTER REQUIREMENTS FOR EDUCATIONAL BUILDINGS,
     UP FOR T H I R D AND F I N A L READING. ORDINANCE NO. 5955 IS SPONSORED BY THE DIVISION
     OF PLANNING AND DEVELOPMENT.

Councilwoman White made a statement of recusal due to her employment.

MOTION:   Swearengen-Washington
SECOND:   Warren
AYES:     Carlisle, Easter-Thomas, Ford, Green, Logan, Smiley, Spinosa,
          Swearengen-Washington, Warren, and Chairman Canale.
RECUSED:  White
          Cooper-Sutton and Walker did not cast a vote.

APPROVED
""",
]

# Feb 18, 2025, pp. 7753-7754: a single NAY, and the result on the next page.
FEB_18_2025 = [
    """                                                                                          7753
February 18, 2025

22. RESOLUTION FOR FISCAL YEAR 2025 2ND QUARTER BUDGET ADJUSTMENT TO ADJUST
      EXPENDITURES FOR UNANTICIPATED CIRCUMSTANCES, RELATING TO TRANSPORTATION. ALL
      COUNCIL DISTRICTS. THIS RESOLUTION IS SPONSORED BY THE ADMINISTRATION.

MOTION:  Carlisle
SECOND:  Swearengen-Washington
AYES:    Carlisle, Easter-Thomas, Ford, Green, Logan, Smiley, Swearengen-Washington, Walker,
         Warren, White, and Chairman Canale.
NAY:     Spinosa
         Cooper-Sutton did not cast a vote.
""",
    """                                                                                          7754
February 18, 2025

APPROVED, (REQUEST FOR SAME NIGHT MINUTES), as amended
""",
]

# Apr 8, 2025, p. 7817: a motion to hold, split, with no full stop after the NAYS list.
APR_8_2025 = [
    """20. ORDINANCE SUPPLEMENTING AND AMENDING THE 2021 MEMPHIS MUNICIPAL
    CODE OF ORDINANCES OF THE CITY OF MEMPHIS, TENNESSEE RELATIVE TO ALCOHOLIC
    BEVERAGES, UP FOR T H I R D AND F I N A L READING. ORDINANCE NO. 5934 IS SPONSORED BY
    COUNCILMAN SPINOSA. (HELD FROM 3/25)

Chairman Canale recognized the following person(s) who spoke from the audience:

James McLaren, 6075 Poplar Ave., Memphis, Tennessee 38119

(Special Item #1 - Motion to hold this Item #20.)

MOTION:   Smiley
SECOND:   Warren
AYES:     Cooper-Sutton, Smiley, Walker, Warren, White, and Chairman Canale.
NAYS:     Carlisle, Easter-Thomas, Ford, Spinosa, Swearengen-Washington
          Logan did not cast a vote.
          Green was absent.

Held until April 22, 2025
"""
]

# Apr 23, 2024, p. 7388: the MOTION follows the title with no blank line; Chairman Smiley chaired in 2024.
APR_23_2024 = [
    """7. RESOLUTION PURSUANT TO CHAPTER 9.6 OF THE MEMPHIS AND SHELBY COUNTY UNIFIED
    DEVELOPMENT CODE APPROVING A SPECIAL USE PERMIT AT THE SUBJECT PROPERTY LOCATED
    AT 2961 LAMAR AVENUE. THIS RESOLUTION IS SPONSORED BY THE DIVISION OF PLANNING AND
    DEVELOPMENT.
                                                                                          CASE NO. SUP 23-38
    MOTION: Cooper-Sutton
    SECOND: Swearengen-Washington
    NAYS: Canale, Cooper-Sutton, Easter-Thomas, Ford, Green, Spinosa,
                   Swearengen-Washington, Walker, Warren, White, and Chairman Smiley.
                   Carlisle did not cast a vote.
                   Logan was absent.

FAILED
"""
]

# Feb 24, 2026, p. 7: the chair's title and name on two lines; "Approval of the Minutes" first.
FEB_24_2026 = [
    """Approval of the Minutes of the regular meeting on February 03, 2026, with the following motion:

MOTION:   Carlisle
SECOND:   Canale
AYES:     Canale, Easter-Thomas, Ford, Green, Spinosa, Walker, Warren, White, and Chairwoman
          Swearengen-Washington.
          Carlisle, Cooper-Sutton, and Logan did not cast a vote.
          Smiley was absent.

APPROVED
"""
]


# Dec 16, 2025, pp. 5-6, as OCR reads the scanned copy: Item 34 (the IAFF raise), then Item 35 on the next page.
# No blank line between "ABSTAIN:" and "APPROVED", and the page number misread as "8U95".
DEC_16_2025_OCR = [
    """34. RESOLUTION TO AMEND THE FISCAL YEAR 2026 OPERATING BUDGET. ALL COUNCIL DISTRICTS.
THIS RESOLUTION IS SPONSORED BY THE ADMINISTRATION. (HELD FROM 12/2)

MOTION: Easter-Thomas

SECOND: Smiley

AYES: Easter-Thomas, Ford, Green, Smiley, Spinosa, Swearengen-Washington, Warren,
and Chairman Canale.

NAYS: Carlisle, Cooper-Sutton, and Walker

ABSTAIN: Logan and White
APPROVED

35. PLANNING & DEVELOPMENT DIRECTOR

APPOINTMENT

BRETT RAGSDALE

(REQUEST FOR SAME NIGHT MINUTES)
8U95
December 16, 2025
""",
    """MOTION: Easter-Thomas

SECOND: Swearengen-Washington

AYES: Carlisle, Cooper-Sutton, Easter-Thomas, Ford, Green, Logan, Smiley, Spinosa,
Swearengen-Washington, Walker, Warren, White, and Chairman Canale.

APPROVED
""",
]


def casts_of(motion, day):
    casts, problems = check_motion(motion, day)
    return casts, problems


class ReadMotionsTests(SimpleTestCase):
    def test_a_consent_agenda_is_one_vote_on_all_its_items(self):
        consent, recusal = read_motions(OCT_21_2025)

        self.assertEqual((consent.kind, consent.item_numbers, consent.page), (CONSENT, [2, 3, 4, 5, 6, 38], 1))
        self.assertEqual((consent.moved_by, consent.seconded_by, consent.result),
                         ("Swearengen-Washington", "Spinosa", "APPROVED"))
        casts, problems = casts_of(consent, date(2025, 10, 21))
        self.assertEqual(problems, [])
        self.assertEqual(casts["jb-smiley-jr"], ("none", "did not vote"))
        self.assertEqual(casts["j-ford-canale"], ("yes", ""))

    def test_a_recusal_is_an_abstention_with_its_reason_kept(self):
        _, vote = read_motions(OCT_21_2025)

        self.assertEqual((vote.kind, vote.item_numbers, vote.page), (MAIN, [25], 2))
        self.assertIn("statement of recusal due to her employment", vote.context)
        self.assertIn("UP FOR THIRD AND FINAL READING", vote.title)
        casts, problems = casts_of(vote, date(2025, 10, 21))
        self.assertEqual(problems, [])
        self.assertEqual(casts["janika-white"], ("abstain", "recused"))
        self.assertEqual(casts["pearl-eva-walker"], ("none", "did not vote"))
        self.assertEqual(sum(1 for cast, _ in casts.values() if cast == "yes"), 10)

    def test_the_result_can_be_on_the_next_page(self):
        [vote] = read_motions(FEB_18_2025)

        self.assertEqual(vote.result, "APPROVED, (REQUEST FOR SAME NIGHT MINUTES), as amended")
        casts, problems = casts_of(vote, date(2025, 2, 18))
        self.assertEqual(problems, [])
        self.assertEqual(casts["philip-spinosa"], ("no", ""))
        self.assertEqual(casts["yolanda-cooper-sutton"], ("none", "did not vote"))

    def test_a_motion_to_hold_and_a_list_without_a_full_stop(self):
        [vote] = read_motions(APR_8_2025)

        self.assertEqual((vote.kind, vote.item_numbers, vote.result), (HOLD, [20], "Held until April 22, 2025"))
        casts, problems = casts_of(vote, date(2025, 4, 8))
        self.assertEqual(problems, [])
        self.assertEqual(casts["jana-swearengen-washington"], ("no", ""))
        self.assertEqual(casts["rhonda-logan"], ("none", "did not vote"))
        self.assertEqual(casts["jerri-green"], ("none", "absent"))

    def test_a_motion_right_under_the_title_is_not_lost(self):
        [vote] = read_motions(APR_23_2024)

        self.assertEqual(count_motion_lines(APR_23_2024), 1)
        self.assertEqual((vote.item_numbers, vote.result), ([7], "FAILED"))
        self.assertNotIn("MOTION", vote.title)
        casts, problems = casts_of(vote, date(2024, 4, 23))
        self.assertEqual(problems, [])
        self.assertEqual(casts["jb-smiley-jr"], ("no", ""))  # "Chairman Smiley"

    def test_the_chairs_title_and_name_on_two_lines(self):
        [vote] = read_motions(FEB_24_2026)

        self.assertEqual(vote.kind, MINUTES_APPROVAL)
        casts, problems = casts_of(vote, date(2026, 2, 24))
        self.assertEqual(problems, [])
        self.assertEqual(casts["jana-swearengen-washington"], ("yes", ""))

    def test_an_amendment_names_the_item_it_amends(self):
        pages = ["""(Special Item #2 - Councilwoman Walker motioned to amend Item #39.)

MOTION:   Walker
SECOND:   Logan
AYES:     Carlisle, Cooper-Sutton, Easter-Thomas, Ford, Green, Logan, Smiley, Spinosa,
          Swearengen-Washington, Walker, Warren, White, and Chairman Canale.

APPROVED
"""]
        [vote] = read_motions(pages)

        self.assertEqual((vote.kind, vote.item_numbers), (AMENDMENT, [39]))


    def test_a_roll_call_never_runs_into_the_next_item(self):
        item_34, item_35 = read_motions(DEC_16_2025_OCR)

        self.assertEqual((item_34.item_numbers, item_34.result), ([34], "APPROVED"))
        casts, problems = casts_of(item_34, date(2025, 12, 16))
        self.assertEqual(problems, [])
        not_yes = {slug: cast for slug, (cast, _) in casts.items() if cast != "yes"}
        self.assertEqual(not_yes, {
            "chase-carlisle": "no", "yolanda-cooper-sutton": "no", "pearl-eva-walker": "no",
            "rhonda-logan": "abstain", "janika-white": "abstain",
        })
        # The unanimous vote on the next page is Item 35's, not Item 34's.
        self.assertEqual(item_35.item_numbers, [35])
        self.assertIn("PLANNING & DEVELOPMENT DIRECTOR", item_35.title)


class CheckMotionTests(SimpleTestCase):
    def roll_call(self, ayes):
        return [f"""5. RESOLUTION APPROVING A CONTRACT.

MOTION:   Warren
SECOND:   Logan
AYES:     {ayes}

APPROVED
"""]

    def test_a_misread_name_is_a_problem_never_a_guess(self):
        everyone_but_smiley = ("Carlisle, Cooper-Sutton, Easter-Thomas, Ford, Green, Logan, Smiey, Spinosa, "
                               "Swearengen-Washington, Walker, Warren, White, and Chairman Canale.")
        [vote] = read_motions(self.roll_call(everyone_but_smiley))

        _, problems = check_motion(vote, date(2025, 3, 4))

        self.assertIn("'Smiey' is not a council member on Mar 04, 2025", problems)
        self.assertIn("Not in the roll call: jb-smiley-jr", problems)

    def test_a_member_counted_twice_is_a_problem(self):
        [vote] = read_motions(self.roll_call(
            "Carlisle, Carlisle, Cooper-Sutton, Easter-Thomas, Ford, Green, Logan, Smiley, Spinosa, "
            "Swearengen-Washington, Walker, Warren, White, and Chairman Canale."
        ))

        _, problems = check_motion(vote, date(2025, 3, 4))

        self.assertEqual(problems, ["Carlisle is counted twice"])

    def test_a_withdrawn_motion_has_nothing_to_check(self):
        [vote] = read_motions(["MOTION: Cooper-Sutton\nSECOND: Cooper- Sutton withdrew the motion\n"])

        self.assertEqual(check_motion(vote, date(2025, 8, 19)), ({}, []))


class ItemDetailsTests(SimpleTestCase):
    def test_ordinance_reading_and_member_sponsors(self):
        title = ("ORDINANCE ESTABLISHING DOWNTOWN PARKING GARAGE REVITALIZATION AND SAFETY PROGRAM, UP FOR THIRD AND "
                 "FINAL READING. ORDINANCE NO. 5943 IS SPONSORED BY COUNCILMEMBERS SPINOSA, GREEN, "
                 "SWEARENGEN-WASHINGTON, SMILEY, WARREN, AND LOGAN. (HELD FROM 6/10; 6/24)")

        self.assertEqual(item_details(title), (
            "5943", "third", ["Spinosa", "Green", "Swearengen-Washington", "Smiley", "Warren", "Logan"]
        ))

    def test_the_items_own_ordinance_number_not_the_one_it_amends(self):
        title = ("ORDINANCE AMENDING COMMUNITY BENEFITS ORDINANCE NO. 5953 TO INCLUDE 5C DATA CENTER AS PROPERTY NO. 4 "
                 "IN THE EXHIBIT, UP FOR FIRST READING. ORDINANCE NO. 5991 IS SPONSORED BY COUNCILWOMAN COOPER-SUTTON.")

        self.assertEqual(item_details(title)[0], "5991")

    def test_a_sponsor_that_is_not_a_member_stays_as_written(self):
        title = "RESOLUTION TO AMEND THE FY26 CIP BUDGET. THIS RESOLUTION IS SPONSORED BY THE ADMINISTRATION."

        self.assertEqual(item_details(title), ("", "", ["The Administration"]))

    def test_ford_sr_is_one_sponsor(self):
        title = "RESOLUTION. THIS RESOLUTION IS SPONSORED BY COUNCILMEMBERS EASTER-THOMAS, CANALE, FORD SR."

        self.assertEqual(item_details(title)[2], ["Easter-Thomas", "Canale", "Ford"])


LOST_NUMBER = """17. RESOLUTION TO APPROPRIATE FOUR MILLION DOLLARS FOR THE AUDUBON GOLF CLUBHOUSE.

MOTION:   Warren
SECOND:   Logan
AYES:     Carlisle, Cooper-Sutton, Easter-Thomas, Ford, Green, Logan, Smiley, Spinosa, Swearengen-Washington,
          Walker, Warren, White, and Chairman Canale.

APPROVED

18.
19.

RESOLUTION TO ALLOCATE ,388,000.00 IN CITY COUNCIL COMMUNITY GRANT FUNDS.

MOTION:   White
SECOND:   Logan
AYES:     Carlisle, Cooper-Sutton, Easter-Thomas, Ford, Green, Logan, Smiley, Spinosa, Swearengen-Washington,
          Walker, Warren, White, and Chairman Canale.

APPROVED
"""


class LostItemNumberTests(SimpleTestCase):
    def test_a_vote_after_an_item_whose_number_ocr_lost_is_flagged_not_given_the_item_before(self):
        audubon, grants = read_motions([LOST_NUMBER])
        self.assertEqual(audubon.item_numbers, [17])
        self.assertEqual((grants.item_numbers, grants.title), ([], ""))
        self.assertIn("could not be identified", "; ".join(check_motion(grants, date(2026, 9, 1))[1]))
        self.assertEqual(check_motion(audubon, date(2026, 9, 1))[1], [])


EVERYONE = """AYES:     Carlisle, Cooper-Sutton, Easter-Thomas, Ford, Green, Logan, Smiley, Spinosa,
          Swearengen-Washington, Walker, Warren, White, and Chairman Canale."""


def roll_call(mover, result="APPROVED"):
    return f"MOTION:   {mover}\nSECOND:   Logan\n{EVERYONE}\n\n{result}\n"


class WhichItemTests(SimpleTestCase):
    """The cases a check of 40 crawler votes against the minutes found (Dec 18, 2026)."""

    def test_a_consent_heading_with_a_long_dash(self):  # May 6, 2025
        page = f"""CONSENT AGENDA – Items #11- #14, and #30 were acted upon by one motion. See page 7831 Roll
Call Consent Items.

30. JOINT ORDINANCE ESTABLISHING THE MEMPHIS SHELBY COUNTY BUILDING HOME PROGRAM, UP FOR F I R S T READING.
    (REQUEST TO ADD-ON TO CONSENT AGENDA FOR FIRST READING)

APPROVED, on First Reading ORDINANCE NO. 5946

ROLL CALL CONSENT AGENDA ITEMS:

{roll_call("Warren")}"""
        [vote] = read_motions([page])
        self.assertEqual((vote.kind, vote.item_numbers), (CONSENT, [11, 12, 13, 14, 30]))

    def test_a_special_item_is_its_own_vote_not_the_item_above(self):  # Jun 25, 2024
        page = f"""32. ORDINANCE TO AMEND CHAPTER 21 OF THE CODE OF ORDINANCES, UP FOR T H I R D AND F I N A L READING.

{roll_call("Swearengen-Washington")}
(SPECIAL ITEM #2- Councilman Spinosa's amendment to the operating budget.)

{roll_call("Spinosa", "FAILED")}"""
        item_32, budget = read_motions([page])
        self.assertEqual(item_32.item_numbers, [32])
        self.assertEqual((budget.kind, budget.item_numbers, budget.title),
                         (AMENDMENT, [], "Councilman Spinosa's amendment to the operating budget."))
        self.assertEqual(check_motion(budget, date(2025, 3, 4))[1], [])

    def test_holding_a_later_item_is_named_by_its_heading(self):  # Nov 12, 2024
        page = f"""3. RESOLUTION APPROVING A CONTRACT.

{roll_call("Ford")}
(Special Item #1 – Hold Item #4 until January 2025.)

{roll_call("Easter-Thomas", "FAILED")}"""
        _, hold = read_motions([page])
        self.assertEqual((hold.kind, hold.item_numbers, hold.title), (HOLD, [4], "Hold Item #4 until January 2025."))

    def test_a_lost_number_before_a_referendum_ordinance_is_flagged(self):  # Aug 4, 2026
        page = f"""13. REFERENDUM ORDINANCE TO ESTABLISH LOBBYIST REGISTRATION, UP FOR T H I R D AND F I N A L READING.

{roll_call("White")}
REFERENDUM ORDINANCE TO AMEND THE CHARTER OF THE CITY OF MEMPHIS FOR APPEALS OF CIVIL SERVICE EMPLOYEES, UP FOR
T H I R D AND F I N A L READING. ORDINANCE NO. 5978 IS SPONSORED BY COUNCILMAN CARLISLE.

{roll_call("White")}"""
        item_13, lost = read_motions([page])
        self.assertEqual(item_13.item_numbers, [13])
        self.assertEqual((lost.item_numbers, lost.title), ([], ""))
        self.assertIn("could not be identified", "; ".join(check_motion(lost, date(2026, 8, 4))[1]))

    def test_a_second_roll_call_with_no_heading_is_flagged(self):  # May 7, 2024
        page = f"""17. ORDINANCE TO RENAME THE PINE HILL CLUBHOUSE, UP FOR T H I R D AND F I N A L READING.

{roll_call("Warren", "APPROVED, on Third and Final Reading")}
{roll_call("Canale", "FAILED")}"""
        item_17, unknown = read_motions([page])
        self.assertEqual(item_17.item_numbers, [17])
        self.assertEqual((unknown.item_numbers, unknown.title), ([], ""))

    def test_an_item_taken_out_of_order_right_under_a_withdrawn_one(self):  # Jun 23, 2026
        page = f"""33. RESOLUTION TO AMEND THE FISCAL YEAR 2027 CAPITAL IMPROVEMENT PROGRAM
BUDGET FOR JOHN F. KENNEDY PARK. THIS RESOLUTION IS SPONSORED BY COUNCILWOMAN

LOGAN.
WITHDRAWN
29. RESOLUTION CONFIRMING IMPASSE VOTE OF THE CITY COUNCIL REGARDING TOTAL ECONOMIC PACKAGE OF AFSCME. ALL
COUNCIL DISTRICTS. THIS RESOLUTION IS SPONSORED BY COUNCILMEMBERS SMILEY AND GREEN.

{roll_call("Carlisle", "FAILED")}"""
        [vote] = read_motions([page])
        self.assertEqual(vote.item_numbers, [29])
        self.assertTrue(vote.title.startswith("RESOLUTION CONFIRMING IMPASSE VOTE"))

    def test_a_title_broken_after_a_district_number_in_capitals_goes_on(self):  # Aug 6, 2024
        page = f"""1. RESOLUTION APPROVING AN HONORARY STREET NAME CHANGE ON HORN LAKE ROAD. DISTRICT 7, SUPER DISTRICT
8. THIS RESOLUTION IS SPONSORED BY COUNCILMAN FORD, SR.

{roll_call("Ford")}"""
        [vote] = read_motions([page])
        self.assertEqual(vote.item_numbers, [1])
        self.assertTrue(vote.title.endswith("SPONSORED BY COUNCILMAN FORD, SR."))


class LayoutTests(SimpleTestCase):
    """Layouts and typos found in the minutes (Dec 21, 2026), read exactly as written."""

    def test_a_number_alone_above_the_sponsor_and_committee(self):  # Nov 10, 2026
        page = f"""8.
Vice Chairman
Carlisle
Budget

A RESOLUTION to accept and appropriate a Senior Center Grant Award. District 1. (Request for Same
Night Minutes)

ACTION REQUESTED: Adopt the Resolution

{roll_call("Councilman Carlisle")}"""
        [vote] = read_motions([page])
        self.assertEqual(vote.item_numbers, [8])
        self.assertTrue(vote.title.startswith("A RESOLUTION to accept and appropriate"))

    def test_bold_marks_are_dropped(self):  # Oct 6, 2026
        [vote] = read_motions([f"25. **RESOLUTION** to transfer funds.\n\n{roll_call('Canale', '**APPROVED**')}"])
        self.assertEqual((vote.item_numbers, vote.title, vote.result),
                         ([25], "RESOLUTION to transfer funds.", "APPROVED"))

    def test_a_misread_number_is_flagged_not_given_the_item_before(self):  # Nov 10, 2026: "41." read as "Al."
        page = f"""40. RESOLUTION APPROPRIATING FY27 ALLOCATIONS.

{roll_call("Smiley")}
Al. A RESOLUTION to amend the FY27 Council Community Grant Program allocations.

{roll_call("Carlisle")}"""
        _, lost = read_motions([page])
        self.assertEqual(lost.item_numbers, [])

    def test_moving_that_the_minutes_be_approved(self):  # Oct 6, 2026
        page = f"""30. RESOLUTION APPROVING A CONVEYANCE.

{roll_call("Canale")}
Whereupon Councilman Canale moved that the minutes for the foregoing item be approved on the date the matter was
approved and Councilman Warren seconded the motion.

{roll_call("Canale")}"""
        item_30, minutes = read_motions([page])
        self.assertEqual((item_30.kind, minutes.kind), (MAIN, MINUTES_APPROVAL))

    def casts(self, roll_call_lines, day):
        [vote] = read_motions([f"5. RESOLUTION APPROVING A CONTRACT.\n\nMOTION: Warren\nSECOND: Logan\n"
                               f"{roll_call_lines}\n\nAPPROVED\n"])
        return check_motion(vote, day)

    def test_a_list_ending_in_a_stray_comma_and_a_did_not_vote_sentence(self):  # Apr 9, 2024
        casts, problems = self.casts("""AYES: Canale, Easter-Thomas, Ford, Green, Logan, Swearengen-Washington,
Walker, Warren, and Chairman Smiley.
ABSTAIN: Cooper-Sutton,
Carlisle, Spinosa and White did not cast a vote.""", date(2024, 4, 9))
        self.assertEqual(problems, [])
        self.assertEqual((casts["yolanda-cooper-sutton"][0], casts["janika-white"][0]), ("abstain", "none"))

    def test_two_names_with_the_comma_missing(self):  # Mar 5, 2024
        casts, problems = self.casts("""AYES: Canale, Cooper-Sutton, Ford, Green, Spinosa Swearengen-Washington, Walker,
Warren, White, and Chairman Smiley.
Carlisle and Logan did not cast a vote.
Easter-Thomas was absent.""", date(2024, 3, 5))
        self.assertEqual(problems, [])
        self.assertEqual(casts["jana-swearengen-washington"], ("yes", ""))

    def test_a_list_without_its_full_stop_goes_on_over_names(self):  # Jul 21, 2026
        casts, problems = self.casts("""AYES: Canale, Easter-Thomas, Ford, Green, Spinosa, Walker, Warren, White
and Chairwoman Swearengen-Washington.
Smiley did not cast a vote.
Carlisle, Cooper-Sutton, and Logan were absent.""", date(2026, 7, 21))
        self.assertEqual(problems, [])
        self.assertEqual(casts["jana-swearengen-washington"], ("yes", ""))

    def test_a_did_not_vote_sentence_broken_inside_its_words(self):  # Mar 5, 2024
        casts, problems = self.casts("""AYES: Canale, Ford, Green, Logan, Spinosa, Walker, and Warren.
Carlisle, Cooper-Sutton, Swearengen-Washington, White, and Chairman Smiley did
not cast a vote.
Easter-Thomas was absent.""", date(2024, 3, 5))
        self.assertEqual(problems, [])
        self.assertEqual(casts["jb-smiley-jr"], ("none", "did not vote"))

    def test_names_after_a_full_stop_say_nothing_and_are_flagged(self):  # Mar 5, 2024
        _, problems = self.casts("""AYES: Canale, Carlisle, Cooper-Sutton, Ford, Green, Spinosa, and Walker.
Logan, Swearengen-Washington, Warren, White.
Chairman Smiley did not cast a vote.
Easter-Thomas was absent.""", date(2024, 3, 5))
        self.assertIn("Not in the roll call: jana-swearengen-washington, janika-white, jeff-warren, rhonda-logan",
                      problems)

    def test_did_not_vote_and_absent_both_is_no_vote_once(self):  # Mar 3, 2026
        casts, problems = self.casts("""AYES: Canale, Carlisle, Cooper-Sutton, Ford, Logan, Spinosa, and Chairwoman
Swearengen-Washington.
Smiley, Walker, Warren, and White did not cast a vote.
Easter-Thomas, Green, and Warren were absent.""", date(2026, 3, 3))
        self.assertEqual(problems, [])
        self.assertEqual(casts["jeff-warren"][0], "none")


class ReadMinutesTests(TestCase):
    def setUp(self):
        self.document = Document.objects.create(date=date(2025, 10, 21), kind="minutes", title="Minutes",
                                                url="https://memphistn.gov/m.pdf", file_hash="a" * 64)

    def read(self, pages):
        with patch("crawler.votes.read_pdf", return_value=pages):
            calls = read_minutes(self.document, report=lambda line: None)
        self.document.refresh_from_db()
        return calls

    def test_returns_the_roll_calls_that_passed_their_checks(self):
        consent, ordinance = self.read(OCT_21_2025)

        self.assertEqual((consent.motion.kind, consent.motion.item_numbers), ("consent", [2, 3, 4, 5, 6, 38]))
        self.assertEqual(item_details(ordinance.motion.title)[:2], ("5955", "third"))
        self.assertEqual(ordinance.url, "https://memphistn.gov/m.pdf#page=2")
        self.assertEqual(ordinance.casts["janika-white"], ("abstain", "recused"))
        self.assertEqual(len(ordinance.casts), 13)
        self.assertEqual(self.document.problem, "")
        self.assertEqual(self.document.pages(), OCT_21_2025)  # kept, so the PDF is read only once

    def test_a_roll_call_that_fails_its_checks_is_flagged_and_left_out(self):
        calls = self.read([OCT_21_2025[0].replace("Logan, Spinosa", "Logan, Spinoza")])

        self.assertEqual(calls, [])
        self.assertIn("1 of 1 roll calls failed their checks", self.document.problem)
        self.assertIn("PDF page 1: 'Spinoza' is not a council member", self.document.problem)

    def test_minutes_of_another_meeting_are_flagged_and_not_read(self):
        # The city's link for Mar 18, 2025 opened the Feb 18 minutes; here the Oct 21 copy holds another day's pages.
        calls = self.read([page.replace("October 21, 2025", "October 7, 2025") for page in OCT_21_2025])

        self.assertEqual(calls, [])
        self.assertIn("dated Oct 07, 2025, not Oct 21, 2025", self.document.problem)

    def test_a_copy_that_couldnt_be_read_gives_none(self):
        with patch("crawler.votes.read_pdf", side_effect=FileNotFoundError("tesseract")):
            self.assertIsNone(read_minutes(self.document, report=lambda line: None))
