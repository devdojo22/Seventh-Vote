"""Sponsor detection (simulation.sponsors) and how sponsors reach Claude's question."""

from django.test import SimpleTestCase

from ai.llm import answer_checks, sponsor_text
from simulation.sponsors import find_sponsors

NAMES = [
    "Rhonda Logan", "Jerri Green", "Pearl Eva Walker", "Jana Swearengen-Washington", "Philip Spinosa",
    "Edmund Ford, Sr.", "Michalyn Easter-Thomas", "JB Smiley, Jr.", "Janika White", "Yolanda Cooper-Sutton",
    "Chase Carlisle", "J. Ford Canale", "Jeff Warren",
]
COUNCIL = [(name, name, name.lower().replace(",", "").replace(".", "").replace(" ", "-")) for name in NAMES]


def sponsors(description="", title="Item", listed=None):
    agenda = {"title": title, "description": description}
    if listed is not None:
        agenda["sponsors"] = listed
    return sorted(find_sponsors(agenda, COUNCIL))


class FindSponsorsTests(SimpleTestCase):
    def test_sponsor_line_with_full_names(self):
        self.assertEqual(
            sponsors("Paid leave. Sponsors: Dr. Michalyn Easter-Thomas, Jerri Green, Jeff Warren and "
                     "Yolanda Cooper-Sutton."),
            ["Jeff Warren", "Jerri Green", "Michalyn Easter-Thomas", "Yolanda Cooper-Sutton"],
        )

    def test_minutes_style_surnames_in_capitals(self):
        self.assertEqual(
            sponsors("ORDINANCE NO. 5950 IS SPONSORED BY COUNCILMEMBERS GREEN, SPINOSA, AND WHITE. (HELD FROM 7/8)"),
            ["Janika White", "Jerri Green", "Philip Spinosa"],
        )

    def test_ford_inside_canale_is_not_ford_sr(self):
        self.assertEqual(sponsors("Sponsor: J. Ford Canale. Ford Sr. objected."), ["J. Ford Canale"])
        self.assertEqual(sponsors("Sponsored by Edmund Ford Sr. and Canale"), ["Edmund Ford, Sr.", "J. Ford Canale"])

    def test_names_after_the_sponsor_sentence_are_not_sponsors(self):
        self.assertEqual(sponsors("Sponsored by the Administration. Green said yes."), [])
        self.assertEqual(sponsors("Sponsor: JB Smiley Jr.; Warren opposed"), ["JB Smiley, Jr."])

    def test_no_sponsor_phrase(self):
        self.assertEqual(sponsors("Green and Warren discussed a 12-month pause."), [])

    def test_listed_sponsors_by_name_or_slug(self):
        self.assertEqual(sponsors(listed=["Ford Canale", "jana-swearengen-washington"]),
                         ["J. Ford Canale", "Jana Swearengen-Washington"])


class SponsorPromptTests(SimpleTestCase):
    def test_sponsor_is_told(self):
        agenda = {"sponsorNames": ["Jerri Green", "Yolanda Cooper-Sutton"]}
        text = sponsor_text(agenda, sponsor=True)
        self.assertIn("Sponsors of this item: Jerri Green, Yolanda Cooper-Sutton", text)
        self.assertIn("This member is a sponsor of this item.", text)
        self.assertNotIn("This member is a sponsor", sponsor_text(agenda, sponsor=False))
        self.assertEqual(sponsor_text({}, sponsor=False), "")

    def test_sponsor_not_strong_is_flagged(self):
        result = {"stance": "Lean Oppose", "confidence": "Medium", "answer": "", "reasoning": "", "concerns": [],
                  "levers": [], "questions": [], "citations": [{"label": "E1"}]}
        codes = [c["code"] for c in answer_checks(result, {"E1"}, ["E1"], sponsor=True)]
        self.assertEqual(codes, ["sponsor_not_strong"])
        self.assertEqual(answer_checks(result, {"E1"}, ["E1"]), [])
