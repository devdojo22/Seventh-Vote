"""M3 acceptance criteria through the API: a dossier can be created, edited and versioned with history kept, its
evidence links are stored and retrievable, and delete is a soft archive that can be undone.

Who may do what, and workspace isolation, are covered by core.tests.test_access_control; review status by
council.tests.test_review. Callers are AuthenticatedPrincipal objects passed to force_authenticate."""

import threading
import uuid

from django.db import connection
from django.test import TransactionTestCase
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APITestCase

from council import errors, services
from council.models import Dossier, DossierArchiveEvent, DossierVersion, KeyRecord, Member, VoiceQuote
from council.tests.test_review import AFFILIATE_EDIT, PRINCIPAL, WORKSPACE_ID

MINUTES_URL = "https://memphistn.gov/minutes/2025-06-10.pdf"
VIDEO_URL = "https://memphis.granicus.com/player/clip/1234"


def content(name="Dana Data", **overrides):
    """A dossier body as the React editor sends it, with one piece of every kind of evidence."""
    return {
        "name": name,
        "district": "District 1",
        "profile": "Former teacher.",
        "issuePositions": [
            {
                "topic": "Budget",
                "stance": "Wants a balanced budget.",
                "stanceLabel": "support",
                "evidence": "Said so at the June meeting.",
                "sourceName": "Council minutes",
                "sourceUrl": MINUTES_URL,
            }
        ],
        "keyRecords": [
            {
                "title": "Voted yes on the 2025 budget",
                "type": "vote",
                "outcome": "yes",
                "sourceName": "Council minutes",
                "sourceUrl": MINUTES_URL,
                "date": "2025-06-10",
                "datePrecision": "day",
            }
        ],
        "voiceEvidence": {
            "description": "Plain-spoken.",
            "example": {"quote": "Show me the numbers.", "sourceName": "Granicus", "sourceUrl": VIDEO_URL},
            "quotes": [{"text": "We owe it to the taxpayers.", "sourceName": "Granicus", "sourceUrl": VIDEO_URL}],
        },
        "mayorAlignment": {"relationship": "Independent", "sourceName": "", "sourceUrl": ""},
        **overrides,
    }


class DossierApiTestCase(APITestCase):
    def setUp(self):
        self.client.force_authenticate(user=PRINCIPAL)

    def url(self, name, dossier=None, **kwargs):
        if dossier is not None:
            kwargs["ref"] = str(dossier["id"] if isinstance(dossier, dict) else dossier.id)
        return reverse(name, kwargs=kwargs)

    def create(self, body=None, *, change_note="First draft"):
        response = self.client.post(
            self.url("dossier-list"), {"content": body or content(), "changeNote": change_note}, format="json"
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.content)
        return response.json()

    def save(self, dossier, body, *, base, change_note="Edit"):
        return self.client.put(
            self.url("dossier-detail", dossier),
            {"baseVersionNo": base, "changeNote": change_note, "content": body},
            format="json",
        )

    def editable(self, dossier_json):
        """The current version as the editor would send it back: the same content, lineage ids included."""
        version = dossier_json["currentVersion"]
        return {
            "name": version["name"],
            "district": version["district"],
            "profile": version["profile"],
            "issuePositions": version["issuePositions"],
            "keyRecords": version["keyRecords"],
            "voiceEvidence": version["voiceEvidence"],
            "mayorAlignment": version["mayorAlignment"],
        }


class CreateDossierTests(DossierApiTestCase):
    def test_create_saves_version_one_as_a_draft(self):
        created = self.create(change_note="Built from the June minutes")
        version = created["currentVersion"]
        self.assertEqual(version["versionNo"], 1)
        self.assertEqual(version["status"], "draft")
        self.assertEqual(version["changeNote"], "Built from the June minutes")
        self.assertEqual(version["createdBy"], PRINCIPAL.user_id)
        self.assertEqual(created["member"]["name"], "Dana Data")
        self.assertEqual(created["member"]["slug"], "dana-data")
        self.assertEqual(created["member"]["initials"], "DD")
        self.assertIs(created["member"]["archived"], False)
        self.assertEqual(DossierVersion.objects.filter(dossier_id=created["id"]).count(), 1)

    def test_create_stores_every_section_and_evidence_link(self):
        version = self.create()["currentVersion"]
        self.assertEqual(version["issuePositions"][0]["sourceUrl"], MINUTES_URL)
        self.assertEqual(version["keyRecords"][0]["sourceUrl"], MINUTES_URL)
        self.assertEqual(version["keyRecords"][0]["date"], "2025-06-10")
        self.assertEqual(version["voiceEvidence"]["quotes"][0]["sourceUrl"], VIDEO_URL)
        self.assertEqual(version["voiceEvidence"]["example"]["sourceUrl"], VIDEO_URL)
        # New evidence gets its own lineage id.
        self.assertTrue(uuid.UUID(version["keyRecords"][0]["lineageId"]))
        self.assertTrue(uuid.UUID(version["voiceEvidence"]["quotes"][0]["lineageId"]))

    def test_initials_skip_generational_suffixes(self):
        created = self.create(content(name="Edmund Ford Jr."))
        self.assertEqual(created["member"]["initials"], "EF")

    def test_slugs_stay_unique_and_never_take_the_new_page(self):
        first = self.create(content(name="Jane Doe"))
        second = self.create(content(name="Jane Doe"))
        new_page = self.create(content(name="New"))
        self.assertEqual(first["member"]["slug"], "jane-doe")
        self.assertEqual(second["member"]["slug"], "jane-doe-2")
        self.assertEqual(new_page["member"]["slug"], "new-2")

    def test_dossier_is_reachable_by_slug_and_by_id(self):
        created = self.create()
        by_slug = self.client.get(reverse("dossier-detail", kwargs={"ref": "dana-data"}))
        by_id = self.client.get(self.url("dossier-detail", created))
        self.assertEqual(by_slug.status_code, status.HTTP_200_OK)
        self.assertEqual(by_slug.json()["id"], by_id.json()["id"])

    def test_invalid_dossiers_are_refused_and_nothing_is_saved(self):
        bad_url = content()
        bad_url["keyRecords"][0]["sourceUrl"] = "javascript:alert(1)"
        bad_quote_url = content()
        bad_quote_url["voiceEvidence"]["quotes"][0]["sourceUrl"] = "not a url"
        cases = {
            "no name": content(name=""),
            "evidence link that is not a web address": bad_url,
            "quote link that is not a web address": bad_quote_url,
            "unknown record type": content(keyRecords=[{"title": "x", "type": "rumour"}]),
            "lineage id on a brand-new dossier": content(
                keyRecords=[{"title": "x", "type": "vote", "lineageId": str(uuid.uuid4())}]
            ),
        }
        for case, body in cases.items():
            with self.subTest(case=case):
                response = self.client.post(self.url("dossier-list"), {"content": body}, format="json")
                self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST, response.content)
                self.assertEqual(response.json()["code"], "validation_error")
        self.assertEqual(Member.objects.count(), 0)
        self.assertEqual(Dossier.objects.count(), 0)

    def test_list_shows_active_dossiers_by_name(self):
        self.create(content(name="Zed Zulu"))
        self.create(content(name="Ann Able"))
        listed = self.client.get(self.url("dossier-list")).json()
        self.assertEqual([d["member"]["name"] for d in listed], ["Ann Able", "Zed Zulu"])
        self.assertEqual(listed[0]["currentVersionNo"], 1)
        self.assertEqual(listed[0]["status"], "draft")


class EditDossierTests(DossierApiTestCase):
    def test_saving_adds_a_new_version_and_keeps_the_old_one(self):
        created = self.create()
        body = self.editable(created)
        body["profile"] = "Former teacher and union rep."
        response = self.save(created, body, base=1, change_note="Added union role")
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.content)

        current = response.json()["currentVersion"]
        self.assertEqual(current["versionNo"], 2)
        self.assertEqual(current["profile"], "Former teacher and union rep.")
        self.assertEqual(current["changeNote"], "Added union role")
        self.assertEqual(current["status"], "draft")

        old = self.client.get(self.url("dossier-version-detail", created, version_no=1)).json()
        self.assertEqual(old["profile"], "Former teacher.")
        self.assertEqual(old["changeNote"], "First draft")

    def test_identity_changes_are_mirrored_on_the_member(self):
        created = self.create()
        body = self.editable(created)
        body["name"] = "Dana Data-Smith"
        body["district"] = "Super District 8"
        saved = self.save(created, body, base=1).json()
        self.assertEqual(saved["member"]["name"], "Dana Data-Smith")
        self.assertEqual(saved["member"]["district"], "Super District 8")
        self.assertEqual(saved["member"]["slug"], "dana-data", "a rename must not break existing links")

    def test_generated_initials_follow_a_rename_but_typed_ones_are_kept(self):
        generated = self.create(content(name="Dana Data"))
        body = self.editable(generated)
        body["name"] = "Robin Roe"
        body["initials"] = "DD"  # the editor sends the stored initials back
        self.assertEqual(self.save(generated, body, base=1).json()["member"]["initials"], "RR")

        typed = self.create(content(name="Jo Jones", initials="JJX"))
        body = self.editable(typed)
        body["name"] = "Jo Smith"
        body["initials"] = "JJX"
        self.assertEqual(self.save(typed, body, base=1).json()["member"]["initials"], "JJX")

    def test_a_section_left_out_is_saved_as_empty(self):
        created = self.create()
        body = self.editable(created)
        del body["issuePositions"]
        saved = self.save(created, body, base=1).json()["currentVersion"]
        self.assertEqual(saved["issuePositions"], [])

    def test_saving_on_an_old_version_is_a_conflict_and_saves_nothing(self):
        created = self.create()
        self.assertEqual(self.save(created, self.editable(created), base=1).status_code, status.HTTP_200_OK)

        stale = self.editable(created)
        stale["profile"] = "Someone else's edit."
        response = self.save(created, stale, base=1)
        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT, response.content)
        self.assertEqual(response.json()["code"], "version_conflict")
        self.assertEqual(response.json()["details"], {"currentVersionNo": 2})
        self.assertEqual(DossierVersion.objects.filter(dossier_id=created["id"]).count(), 2)
        detail = self.client.get(self.url("dossier-detail", created)).json()
        self.assertEqual(detail["currentVersion"]["profile"], "Former teacher.")

    def test_an_affiliate_with_the_edit_grant_can_save(self):
        created = self.create()
        self.client.force_authenticate(user=AFFILIATE_EDIT)
        response = self.save(created, self.editable(created), base=1)
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.content)
        self.assertEqual(response.json()["currentVersion"]["createdBy"], AFFILIATE_EDIT.user_id)


class VersionHistoryTests(DossierApiTestCase):
    def test_history_lists_every_version_newest_first(self):
        created = self.create(change_note="v1")
        body = self.editable(created)
        for version_no in (1, 2):
            body["profile"] = f"Profile {version_no + 1}"
            self.save(created, body, base=version_no, change_note=f"v{version_no + 1}")

        history = self.client.get(self.url("dossier-versions", created)).json()
        self.assertEqual([v["versionNo"] for v in history], [3, 2, 1])
        self.assertEqual([v["changeNote"] for v in history], ["v3", "v2", "v1"])
        self.assertEqual([v["isCurrent"] for v in history], [True, False, False])

        for version_no, profile in ((1, "Former teacher."), (2, "Profile 2"), (3, "Profile 3")):
            with self.subTest(version_no=version_no):
                old = self.client.get(self.url("dossier-version-detail", created, version_no=version_no)).json()
                self.assertEqual(old["profile"], profile)

    def test_a_version_that_does_not_exist_is_404(self):
        created = self.create()
        response = self.client.get(self.url("dossier-version-detail", created, version_no=9))
        self.assertEqual(response.status_code, status.HTTP_404_NOT_FOUND)

    def test_old_evidence_rows_are_never_rewritten(self):
        created = self.create()
        first_row = KeyRecord.objects.get(version__dossier_id=created["id"])
        body = self.editable(created)
        body["keyRecords"][0]["title"] = "Voted yes on the amended 2025 budget"
        self.save(created, body, base=1)

        first_row.refresh_from_db()
        self.assertEqual(first_row.title, "Voted yes on the 2025 budget")
        self.assertEqual(KeyRecord.objects.filter(version__dossier_id=created["id"]).count(), 2)


class EvidenceTests(DossierApiTestCase):
    def test_edited_evidence_keeps_its_lineage_and_new_evidence_gets_a_new_one(self):
        created = self.create()
        record_lineage = created["currentVersion"]["keyRecords"][0]["lineageId"]
        quote_lineage = created["currentVersion"]["voiceEvidence"]["quotes"][0]["lineageId"]

        body = self.editable(created)
        body["keyRecords"][0]["title"] = "Voted yes on the amended 2025 budget"
        body["keyRecords"].append({"title": "Sponsored the transit plan", "type": "sponsorship"})
        saved = self.save(created, body, base=1).json()["currentVersion"]

        self.assertEqual(saved["keyRecords"][0]["lineageId"], record_lineage)
        self.assertEqual(saved["voiceEvidence"]["quotes"][0]["lineageId"], quote_lineage)
        self.assertNotIn(saved["keyRecords"][1]["lineageId"], (record_lineage, quote_lineage))

    def test_a_lineage_id_from_another_dossier_is_refused(self):
        mine = self.create(content(name="Dana Data"))
        theirs = self.create(content(name="Eli Else"))
        borrowed = theirs["currentVersion"]["keyRecords"][0]["lineageId"]

        body = self.editable(mine)
        body["keyRecords"][0]["lineageId"] = borrowed
        response = self.save(mine, body, base=1)
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST, response.content)
        self.assertIn("lineageId", response.json()["details"]["content"]["keyRecords"]["0"])
        self.assertEqual(DossierVersion.objects.filter(dossier_id=mine["id"]).count(), 1)

    def test_the_same_lineage_id_twice_in_one_save_is_refused(self):
        created = self.create()
        body = self.editable(created)
        body["keyRecords"].append(dict(body["keyRecords"][0]))
        response = self.save(created, body, base=1)
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST, response.content)

    def test_evidence_lists_every_cited_source_with_its_kind(self):
        created = self.create()
        evidence = self.client.get(self.url("dossier-evidence", created)).json()
        self.assertEqual(
            [(item["kind"], item["sourceUrl"]) for item in evidence],
            [
                ("issue_position", MINUTES_URL),
                ("key_record", MINUTES_URL),
                ("quote", VIDEO_URL),
                ("voice_example", VIDEO_URL),
            ],
            "the mayor alignment has no source, so it is not listed",
        )

    def test_evidence_of_an_older_version(self):
        created = self.create()
        body = self.editable(created)
        body["keyRecords"] = []
        self.save(created, body, base=1)

        current = self.client.get(self.url("dossier-evidence", created)).json()
        old = self.client.get(self.url("dossier-evidence", created), {"version": 1}).json()
        self.assertNotIn("key_record", [item["kind"] for item in current])
        self.assertIn("key_record", [item["kind"] for item in old])

    def test_evidence_version_must_be_a_positive_whole_number(self):
        created = self.create()
        for raw in ("0", "-1", "abc", "1.5", "²"):
            with self.subTest(version=raw):
                response = self.client.get(self.url("dossier-evidence", created), {"version": raw})
                self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST, response.content)
        missing = self.client.get(self.url("dossier-evidence", created), {"version": "9"})
        self.assertEqual(missing.status_code, status.HTTP_404_NOT_FOUND)


class ArchiveTests(DossierApiTestCase):
    def archive(self, dossier):
        return self.client.delete(self.url("dossier-detail", dossier))

    def restore(self, dossier):
        return self.client.post(self.url("dossier-restore", dossier))

    def test_delete_archives_and_keeps_every_version(self):
        created = self.create()
        self.save(created, self.editable(created), base=1)

        self.assertEqual(self.archive(created).status_code, status.HTTP_204_NO_CONTENT)

        self.assertTrue(Dossier.objects.filter(pk=created["id"]).exists())
        self.assertEqual(DossierVersion.objects.filter(dossier_id=created["id"]).count(), 2)
        detail = self.client.get(self.url("dossier-detail", created))
        self.assertEqual(detail.status_code, status.HTTP_200_OK, "archived dossiers stay readable")
        self.assertIs(detail.json()["member"]["archived"], True)
        history = self.client.get(self.url("dossier-versions", created)).json()
        self.assertEqual(len(history), 2)

    def test_archived_dossiers_move_to_the_archived_list(self):
        kept = self.create(content(name="Ann Able"))
        archived = self.create(content(name="Zed Zulu"))
        self.archive(archived)
        active = self.client.get(self.url("dossier-list")).json()
        only_archived = self.client.get(self.url("dossier-list"), {"archived": "true"}).json()
        self.assertEqual([d["id"] for d in active], [kept["id"]])
        self.assertEqual([d["id"] for d in only_archived], [archived["id"]])

    def test_an_archived_dossier_cannot_be_edited(self):
        created = self.create()
        self.archive(created)
        response = self.save(created, self.editable(created), base=1)
        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT, response.content)
        self.assertEqual(response.json()["code"], "dossier_archived")
        self.assertEqual(DossierVersion.objects.filter(dossier_id=created["id"]).count(), 1)

    def test_restore_makes_it_active_and_editable_again(self):
        created = self.create()
        self.archive(created)
        restored = self.restore(created)
        self.assertEqual(restored.status_code, status.HTTP_200_OK, restored.content)
        self.assertIs(restored.json()["member"]["archived"], False)
        self.assertEqual(self.save(created, self.editable(created), base=1).status_code, status.HTTP_200_OK)

    def test_archive_history_records_who_and_what_newest_first(self):
        created = self.create()
        self.archive(created)
        self.client.force_authenticate(user=AFFILIATE_EDIT)
        self.restore(created)

        history = self.client.get(self.url("dossier-archive-history", created)).json()
        self.assertEqual([(e["action"], e["performedBy"]) for e in history], [
            ("restored", AFFILIATE_EDIT.user_id),
            ("archived", PRINCIPAL.user_id),
        ])

    def test_archiving_or_restoring_twice_logs_once(self):
        created = self.create()
        self.archive(created)
        self.assertEqual(self.archive(created).status_code, status.HTTP_204_NO_CONTENT)
        self.restore(created)
        self.assertEqual(self.restore(created).status_code, status.HTTP_200_OK)
        actions = list(DossierArchiveEvent.objects.filter(dossier_id=created["id"]).values_list("action", flat=True))
        self.assertEqual(sorted(actions), ["archived", "restored"])


class ConcurrentSaveTests(TransactionTestCase):
    """Two people saving the same version at the same moment: the row lock in services.save_dossier lets exactly
    one win, and the other gets the version conflict. Runs with real transactions, one connection per thread."""

    def test_only_one_of_two_simultaneous_saves_wins(self):
        dossier = services.create_dossier(
            workspace_id=WORKSPACE_ID, user_id=PRINCIPAL.user_id, member_data={}, content={"name": "Dana Data"},
            change_note="",
        )
        start = threading.Barrier(2)
        outcomes = []

        def save(profile):
            try:
                start.wait(timeout=10)
                services.save_dossier(
                    dossier=Dossier.objects.get(pk=dossier.pk), user_id=PRINCIPAL.user_id, base_version_no=1,
                    member_data={}, content={"name": "Dana Data", "profile": profile}, change_note=profile,
                )
                outcomes.append("saved")
            except errors.Conflict as conflict:
                outcomes.append(conflict.get_codes())
            finally:
                connection.close()

        threads = [threading.Thread(target=save, args=(profile,)) for profile in ("Edit A", "Edit B")]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=30)

        self.assertEqual(sorted(outcomes, key=str), ["saved", "version_conflict"])
        versions = DossierVersion.objects.filter(dossier=dossier).order_by("version_no")
        self.assertEqual([v.version_no for v in versions], [1, 2])
        self.assertEqual(VoiceQuote.objects.filter(version__dossier=dossier).count(), 0)
