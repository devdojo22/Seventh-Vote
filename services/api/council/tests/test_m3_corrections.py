"""M3 data corrections: the Memphis snapshot against the official council record, the importer, provenance labels,
procedural votes in the AI evidence, and apply_memphis_corrections on a workspace imported from the earlier
snapshot. Official sources: signed minutes of Oct 6, 2026 (p. 8336) and Oct 20, 2026 (pp. 8352, 8364-8365) and
the Nov 24, 2026 agenda (roster on p. 2, items 18-19)."""

import copy
import json
import re
import uuid
from io import StringIO
from unittest import mock

from django.core.management import call_command
from django.test import TestCase
from django.urls import reverse
from rest_framework.test import APIClient

from ai.embeddings import PROCEDURAL_NOTE, DossierEmbedder
from ai.llm import INSTRUCTIONS
from ai.tests.helpers import caller
from council import provenance, review, services
from council.management.commands import apply_memphis_corrections as corrections
from council.management.commands.import_memphis import FIXTURE, IMPORT_USER_ID, _content, _key_record, _outcome
from council.models import CouncilOfficer, Dossier, KeyRecord, Member, ReviewStatus
from council.serializers import DossierContentSerializer
from council.simulation_version import simulation_version


SNAPSHOT = {member["id"]: member for member in json.loads(FIXTURE.read_text(encoding="utf-8"))}
OCT_20 = "2026-10-20"
AI_NOTE = f"({provenance.AI_SUMMARY}"


def _votes(slug):
    return SNAPSHOT[slug]["key_votes"]


def _hosts(host):
    found = []

    def walk(node):
        if isinstance(node, list):
            for item in node:
                walk(item)
        elif isinstance(node, dict):
            if host in str(node.get("source_url", "")):
                found.append(node)
            for value in node.values():
                walk(value)

    walk(list(SNAPSHOT.values()))
    return found


class SnapshotMatchesOfficialRecordTests(TestCase):
    def test_ord_5982_roll_call_on_oct_20_is_the_official_6_6(self):
        cast = {}
        for slug, member in SNAPSHOT.items():
            for vote in member["key_votes"]:
                item = vote["item"]
                if vote["date"] == OCT_20 and "5982" in item and "hold" not in item.lower():
                    cast.setdefault(slug, []).append(_outcome(vote["position"]))
        self.assertTrue(all(len(outcomes) == 1 for outcomes in cast.values()), cast)
        outcome = {slug: outcomes[0] for slug, outcomes in cast.items()}
        ayes = {slug for slug, value in outcome.items() if value == "yes"}
        nays = {slug for slug, value in outcome.items() if value == "no"}
        self.assertEqual(ayes, {"michalyn-easter-thomas", "jerri-green", "jb-smiley-jr", "philip-spinosa",
                                "pearl-eva-walker", "jana-swearengen-washington"})
        self.assertEqual(nays, {"j-ford-canale", "chase-carlisle", "edmund-ford-sr", "rhonda-logan", "jeff-warren",
                                "janika-white"})
        self.assertEqual(outcome["yolanda-cooper-sutton"], "none")  # absent

    def test_spinosa_voted_aye_on_ord_5982(self):
        vote = next(v for v in _votes("philip-spinosa") if v["date"] == OCT_20 and "5982" in v["item"])
        self.assertEqual(_outcome(vote["position"]), "yes")

    def test_swearengen_washington_oct_20_votes_cite_the_signed_minutes(self):
        votes = [v for v in _votes("jana-swearengen-washington") if v["date"] == OCT_20]
        self.assertEqual([_outcome(v["position"]) for v in votes], ["yes", "no", "yes"])
        self.assertEqual([v.get("record_type") for v in votes], [None, "procedural_vote", None])
        for vote in votes:
            self.assertIn("signed-10-20-26-minutes.pdf", vote["source_url"])

    def test_every_motion_to_hold_is_procedural_and_keeps_its_position(self):
        holds = [v for m in SNAPSHOT.values() for v in m["key_votes"]
                 if "motion to hold" in v["item"].lower() or v["item"].startswith("Vote against holding")]
        self.assertEqual(len(holds), 15)
        for vote in holds:
            self.assertEqual(vote.get("record_type"), "procedural_vote", vote["id"])
        oct_6 = {slug: _outcome(v["position"]) for slug in SNAPSHOT for v in _votes(slug)
                 if v["date"] == "2026-10-06" and "hold" in v["item"].lower()}
        # Oct 6 minutes p. 8336: Ayes include Canale, Carlisle, Logan; Nays include Green.
        self.assertEqual(oct_6, {"rhonda-logan": "yes", "jerri-green": "no", "chase-carlisle": "yes",
                                 "j-ford-canale": "yes"})

    def test_ordinary_votes_are_not_marked_procedural(self):
        record = _key_record(next(v for v in _votes("jeff-warren") if v["item"] == "Vote on Ord. 5982"))
        self.assertEqual((record["type"], record["outcome"]), ("vote", "no"))

    def test_names_use_the_titles_on_the_official_roster_once(self):
        titled = {slug for slug, m in SNAPSHOT.items() if m["name"].startswith("Dr. ")}
        self.assertEqual(titled, {"michalyn-easter-thomas", "jeff-warren"})
        for member in SNAPSHOT.values():
            self.assertNotIn("Dr. Dr.", member["name"])

    def test_sitting_officers_are_not_described_as_having_no_role(self):
        self.assertTrue(SNAPSHOT["jana-swearengen-washington"]["leadership_role"].startswith("Chairwoman (2026"))
        self.assertTrue(SNAPSHOT["chase-carlisle"]["leadership_role"].startswith("Vice Chairman (2026"))
        for slug in ("michalyn-easter-thomas", "philip-spinosa"):
            self.assertIn("Not a council officer during 2026", SNAPSHOT[slug]["leadership_role"])
        self.assertNotIn("acclamation", json.dumps(SNAPSHOT))  # not in any source we could verify

    def test_generated_summaries_and_unverified_copies_are_labelled_and_links_kept(self):
        summaries, copies = _hosts("citizenportal.ai"), _hosts("beaconjournal.com")
        self.assertEqual((len(summaries), len(copies)), (27, 32))
        for source in summaries:
            self.assertIn(AI_NOTE, source["source_name"])
        for source in copies:
            self.assertIn(provenance.UNVERIFIED_COPY, source["source_name"])


class ProvenanceTests(TestCase):
    def test_ai_summaries_are_labelled_once(self):
        url = "https://citizenportal.ai/articles/123"
        cases = {
            "Citizen Portal": f"Citizen Portal ({provenance.AI_SUMMARY})",
            "Citizen Portal (AI-generated meeting summary)": f"Citizen Portal ({provenance.AI_SUMMARY})",
            "Citizen Portal (Plant Road, 2025)": f"Citizen Portal ({provenance.AI_SUMMARY}; Plant Road, 2025)",
            "Citizen Portal; Commercial Appeal": f"Citizen Portal ({provenance.AI_SUMMARY}); Commercial Appeal",
            "": f"Citizen Portal ({provenance.AI_SUMMARY})",
        }
        for name, expected in cases.items():
            self.assertEqual(provenance.source_name(name, url), expected)
            self.assertEqual(provenance.source_name(expected, url), expected)

    def test_unverified_copies_are_flagged_and_official_sources_untouched(self):
        copy_url = "https://www.beaconjournal.com/story/news/x/"
        flagged = provenance.source_name("Commercial Appeal", copy_url)
        self.assertEqual(flagged, f"Commercial Appeal {provenance.UNVERIFIED_COPY}")
        self.assertEqual(provenance.source_name(flagged, copy_url), flagged)
        official = "Signed council minutes, Oct 20, 2026, p. 8364"
        self.assertEqual(provenance.source_name(official, "https://memphistn.gov/x.pdf"), official)
        self.assertEqual(provenance.source_name("Instagram post", ""), "Instagram post")


class ImportAndAiTests(TestCase):
    def test_outcome_reads_a_vote_with_or_without_a_full_stop(self):
        self.assertEqual(_outcome("Yes."), "yes")
        self.assertEqual(_outcome("No. Minutes p. 8364."), "no")
        self.assertEqual(_outcome("Abstain."), "abstain")
        self.assertEqual(_outcome("Yes (co-sponsor)."), "yes")
        self.assertEqual(_outcome("Absent: listed absent in the roll call."), "none")
        self.assertEqual(_outcome("Nonetheless supportive"), "none")
        self.assertEqual(_outcome("Strong support signal"), "none")

    def test_self_described_procedural_votes_are_procedural(self):
        for slug, record_id in (("yolanda-cooper-sutton", "yolanda-cooper-sutton-vote-26"),
                                ("jana-swearengen-washington", "jana-swearengen-washington-vote-2")):
            vote = next(v for v in _votes(slug) if v["id"] == record_id)
            self.assertEqual((_key_record(vote)["type"], _key_record(vote)["outcome"]), ("procedural_vote", "yes"))

    def test_importer_keeps_the_snapshot_record_type(self):
        hold = next(v for v in _votes("jeff-warren") if v["item"] == "Vote against holding Ord. 5986")
        self.assertEqual((_key_record(hold)["type"], _key_record(hold)["outcome"]), ("procedural_vote", "no"))

    def test_initials_skip_titles(self):
        self.assertEqual(services.derive_initials("Dr. Jeff Warren"), "JW")
        self.assertEqual(services.derive_initials("Dr. Michalyn Easter-Thomas"), "ME")
        self.assertEqual(services.derive_initials("Edmund Ford, Sr."), "EF")

    def test_procedural_votes_reach_the_model_as_procedural(self):
        self.assertIn("A procedural vote (to hold, defer or schedule an item)", INSTRUCTIONS)
        content = {
            "name": "Pat Example",
            "key_records": [
                {"record_type": "procedural_vote", "title": "Motion to hold Ord. 1", "outcome": "no"},
                {"record_type": "vote", "title": "Ord. 1, final reading", "outcome": "no"},
            ],
        }
        dossier = services.create_dossier(
            workspace_id=str(uuid.uuid4()), user_id=IMPORT_USER_ID, member_data={}, content=content, change_note=""
        )
        with mock.patch("ai.embeddings.load_model"):
            pieces = DossierEmbedder().make_pieces(dossier.current_version)
        hold = next(p["text"] for p in pieces if "Motion to hold" in p["text"])
        final = next(p["text"] for p in pieces if "final reading" in p["text"])
        self.assertIn("Procedural vote: Motion to hold Ord. 1. Outcome: No.", hold)
        self.assertIn(PROCEDURAL_NOTE.strip(), hold)
        self.assertNotIn(PROCEDURAL_NOTE.strip(), final)


# ---- apply_memphis_corrections ------------------------------------------------------------------------------

PREVIOUS_LEADERSHIP = {
    "jana-swearengen-washington": "none for 2027 (Chairwoman during 2026; Michalyn Easter-Thomas announced as 2027 "
                                  "Chairwoman, Dec. 1, 2026)",
    "michalyn-easter-thomas": "Chairwoman (2027 calendar year, announced by the council Dec. 1, 2026)",
}


def _as_previously_imported(slug):
    """The dossier content the earlier snapshot produced: no title, old leadership text, holds as plain votes,
    Swearengen-Washington's Oct 20 votes missing and source names without provenance notes."""
    member = copy.deepcopy(SNAPSHOT[slug])
    member["name"] = member["name"].removeprefix("Dr. ")
    member["leadership_role"] = PREVIOUS_LEADERSHIP.get(slug, member["leadership_role"])
    added = corrections.ADDED_RECORDS.get(slug, ())
    member["key_votes"] = [v for v in member["key_votes"] if v["id"] not in added]
    for vote in member["key_votes"]:
        vote.pop("record_type", None)
    content = _content(member)
    for record in content["keyRecords"]:  # the earlier _outcome missed "Yes." / "No." with a full stop
        first_word = re.split(r"[\s(;,:]", record["description"].strip().lower(), maxsplit=1)[0]
        record["outcome"] = first_word if first_word in ("yes", "no", "abstain") else "none"
        record["type"] = "vote" if record["outcome"] != "none" else "other"

    def strip(node):
        if isinstance(node, list):
            for item in node:
                strip(item)
        elif isinstance(node, dict):
            if isinstance(node.get("sourceName"), str):
                name = node["sourceName"].replace(f" {provenance.UNVERIFIED_COPY}", "")
                node["sourceName"] = name.replace(f" ({provenance.AI_SUMMARY})", "").replace(
                    f"({provenance.AI_SUMMARY}; ", "(")
            for value in node.values():
                strip(value)

    strip(content)
    serializer = DossierContentSerializer(data=content)
    assert serializer.is_valid(), serializer.errors
    return serializer.validated_data


class ApplyCorrectionsTests(TestCase):
    def setUp(self):
        self.workspace_id = str(uuid.uuid4())
        self.other_workspace_id = str(uuid.uuid4())
        for slug in ("jana-swearengen-washington", "jeff-warren", "michalyn-easter-thomas"):
            self._import(self.workspace_id, slug)
        self._import(self.other_workspace_id, "jeff-warren")

    def _import(self, workspace_id, slug):
        return services.create_dossier(
            workspace_id=workspace_id, user_id=IMPORT_USER_ID, member_data={"slug": slug},
            content=_as_previously_imported(slug), change_note="Imported from the earlier snapshot.",
        )

    def _run(self, *args, workspace_id=None):
        out = StringIO()
        with mock.patch(
            "council.management.commands.import_memphis.Command._workspace_id",
            return_value=workspace_id or self.workspace_id,
        ):
            call_command("apply_memphis_corrections", *args, stdout=out)
        return out.getvalue()

    def _dossier(self, slug, workspace_id=None):
        return Dossier.objects.select_related("member", "current_version").get(
            workspace_id=workspace_id or self.workspace_id, member__slug=slug
        )

    def _records(self, dossier):
        return {r.title: r for r in dossier.current_version.key_records.all()}

    def test_dry_run_saves_nothing(self):
        output = self._run("--dry-run")
        self.assertIn("Dry run, nothing saved: 3 dossiers would get", output)
        for slug in ("jana-swearengen-washington", "jeff-warren", "michalyn-easter-thomas"):
            self.assertEqual(self._dossier(slug).current_version.version_no, 1)

    def test_corrections_are_saved_as_a_new_draft_version_and_history_is_kept(self):
        before = self._records(self._dossier("jeff-warren"))
        self._run()

        warren = self._dossier("jeff-warren")
        version = warren.current_version
        self.assertEqual((version.version_no, version.status), (2, ReviewStatus.DRAFT))
        self.assertTrue(version.change_note.startswith("Verified corrections from the official council record"))
        self.assertEqual((warren.member.name, warren.member.initials), ("Dr. Jeff Warren", "JW"))
        self.assertEqual(warren.versions.get(version_no=1).name, "Jeff Warren")

        records = self._records(warren)
        hold = records["Vote against holding Ord. 5986"]
        self.assertEqual((hold.record_type, hold.outcome), (KeyRecord.RecordType.PROCEDURAL_VOTE, "no"))
        final = records["Vote on Ord. 5982"]  # "No. The item failed on a tie.": no outcome before the fix
        self.assertEqual((before["Vote on Ord. 5982"].record_type, before["Vote on Ord. 5982"].outcome),
                         ("other", "none"))
        self.assertEqual((final.record_type, final.outcome), (KeyRecord.RecordType.VOTE, "no"))
        self.assertEqual(final.description, before["Vote on Ord. 5982"].description)
        for title, record in records.items():
            self.assertEqual(record.lineage_id, before[title].lineage_id, title)  # citations survive
            self.assertEqual(record.source_url, before[title].source_url, title)

    def test_missing_oct_20_votes_and_leadership_are_corrected(self):
        self._run()
        chair = self._dossier("jana-swearengen-washington")
        self.assertEqual(chair.member.leadership_role, SNAPSHOT["jana-swearengen-washington"]["leadership_role"])
        oct_20 = [r for r in chair.current_version.key_records.all() if str(r.date) == OCT_20]
        self.assertEqual(
            [(r.record_type, r.outcome) for r in oct_20],
            [("vote", "yes"), ("procedural_vote", "no"), ("vote", "yes")],
        )
        easter_thomas = self._dossier("michalyn-easter-thomas")
        self.assertEqual(easter_thomas.member.name, "Dr. Michalyn Easter-Thomas")
        self.assertIn("Not a council officer during 2026", easter_thomas.member.leadership_role)

    def test_source_names_are_labelled_and_links_unchanged(self):
        self._run()
        for slug in ("jana-swearengen-washington", "jeff-warren", "michalyn-easter-thomas"):
            version = self._dossier(slug).current_version
            sources = [(r.source_name, r.source_url) for r in version.key_records.all()]
            sources += [(q.source_name, q.source_url) for q in version.quotes.all()]
            sources += [(p.get("sourceName", ""), p.get("sourceUrl", "")) for p in version.issue_positions]
            for name, url in sources:
                if "citizenportal.ai" in url:
                    self.assertIn(AI_NOTE, name)
                if "beaconjournal.com" in url:
                    self.assertIn(provenance.UNVERIFIED_COPY, name)

    def test_running_again_changes_nothing(self):
        self._run()
        output = self._run()
        self.assertIn("Done: 0 dossiers got a new Draft version", output)
        self.assertEqual(self._dossier("jeff-warren").current_version.version_no, 2)

    def test_other_workspaces_are_untouched(self):
        self._run()
        other = self._dossier("jeff-warren", self.other_workspace_id)
        self.assertEqual((other.current_version.version_no, other.member.name), (1, "Jeff Warren"))

    def test_text_a_person_edited_is_left_alone(self):
        dossier = self._dossier("michalyn-easter-thomas")
        content = DossierContentSerializer(data={
            **json.loads(json.dumps(corrections.DossierVersionSerializer(dossier.current_version).data)),
            "leadershipRole": "Edited by the team",
        })
        self.assertTrue(content.is_valid(), content.errors)
        services.save_dossier(dossier=dossier, user_id=IMPORT_USER_ID, base_version_no=1, member_data={},
                              content=content.validated_data, change_note="team edit")

        output = self._run()
        self.assertIn("michalyn-easter-thomas: left as is, leadership role was edited", output)
        dossier = self._dossier("michalyn-easter-thomas")
        self.assertEqual(dossier.member.leadership_role, "Edited by the team")
        self.assertEqual(dossier.member.name, "Dr. Michalyn Easter-Thomas")  # the other fixes still apply

    def test_api_returns_the_corrected_records_to_this_workspace_only(self):
        self._run()
        client = APIClient()
        client.force_authenticate(user=caller(workspace_id=self.workspace_id))
        council = client.get(reverse("council"))
        self.assertEqual(council.status_code, 200)
        by_slug = {row["member"]["slug"]: row for row in council.json()}
        self.assertEqual(set(by_slug), {"jana-swearengen-washington", "jeff-warren", "michalyn-easter-thomas"})
        warren = by_slug["jeff-warren"]
        self.assertEqual((warren["member"]["name"], warren["member"]["initials"]), ("Dr. Jeff Warren", "JW"))
        # Never approved, so the simulator reads the newest version: the corrected one.
        self.assertEqual((warren["basis"], warren["version"]["versionNo"]), ("unreviewed", 2))
        records = {r["title"]: r for r in warren["version"]["keyRecords"]}
        self.assertEqual(records["Vote against holding Ord. 5986"]["type"], "procedural_vote")
        self.assertEqual(records["Vote on Ord. 5982"]["outcome"], "no")

        chair = client.get(reverse("dossier-detail", args=["jana-swearengen-washington"])).json()
        self.assertTrue(chair["member"]["leadershipRole"].startswith("Chairwoman (2026"))
        ord_5982 = next(r for r in chair["currentVersion"]["keyRecords"] if r["title"].startswith("Ord. 5982"))
        self.assertEqual((ord_5982["type"], ord_5982["outcome"], ord_5982["date"]), ("vote", "yes", OCT_20))

        other = APIClient()
        other.force_authenticate(user=caller(workspace_id=self.other_workspace_id))
        [row] = other.get(reverse("council")).json()
        self.assertEqual((row["member"]["name"], row["version"]["versionNo"]), ("Jeff Warren", 1))

    def test_an_approved_version_stays_what_the_simulator_reads_until_the_corrections_are_approved(self):
        warren, reviewer = self._dossier("jeff-warren"), caller(workspace_id=self.workspace_id)
        review.change_status(version=warren.current_version, to_status=ReviewStatus.IN_REVIEW, principal=reviewer)
        review.change_status(version=warren.current_version, to_status=ReviewStatus.APPROVED, principal=reviewer)
        self._run()
        chosen = simulation_version(self._dossier("jeff-warren"))
        self.assertEqual((chosen.version.version_no, chosen.basis.value), (1, "approved"))

    def test_officer_sources_replace_only_the_superseded_seed_labels(self):
        chair = Member.objects.get(workspace_id=self.workspace_id, slug="jana-swearengen-washington")
        incoming = Member.objects.get(workspace_id=self.workspace_id, slug="michalyn-easter-thomas")
        seeded = CouncilOfficer.objects.create(
            workspace_id=self.workspace_id, office="chair", member=chair, title="Chairwoman",
            start_date="2026-01-01", end_date="2026-12-31", source_label="Council recap, Jan 13, 2026",
            created_by=IMPORT_USER_ID,
        )
        edited = CouncilOfficer.objects.create(
            workspace_id=self.workspace_id, office="chair", member=incoming, title="Chairwoman",
            start_date="2027-01-01", end_date="2027-12-31", source_label="Team's own source",
            source_url="https://example.com/source", created_by=IMPORT_USER_ID,
        )
        self._run()
        seeded.refresh_from_db()
        edited.refresh_from_db()
        self.assertEqual(seeded.source_label, "Council agenda roster, Nov 24, 2026")
        self.assertIn("REVISED-AG-11-24-2026.pdf", seeded.source_url)
        self.assertEqual((edited.source_label, edited.source_url), ("Team's own source", "https://example.com/source"))
        self.assertEqual((str(seeded.start_date), seeded.member_id), ("2026-01-01", chair.id))
