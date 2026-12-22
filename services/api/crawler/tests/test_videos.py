from datetime import timedelta

import httpx
from django.test import SimpleTestCase, TestCase, override_settings
from django.utils import timezone

from crawler.models import Document
from crawler.videos import MAX_NEW, find_videos, published_on


def video(number, title="Memphis City Council: December 8, 2026", channel="Memphis City Council"):
    return {"title": title, "link": f"https://www.youtube.com/watch?v=video{number}", "video_id": f"video{number}",
            "channel": {"name": channel}, "published_date": "6d ago"}


SEARCH = {"video_results": [video(1), video(2, title="Best pizza in Memphis", channel="Memphis Eats"),
                            video(3, title="CITY OF MEMPHIS COUNCIL MEETING (12-15-2026)", channel="NEMCTV6")]}
TRANSCRIPT = {"transcript": [{"start_ms": 0, "start_time_text": "0:00", "snippet": "the meeting will come to order"},
                             {"start_ms": 4000, "start_time_text": "0:04", "snippet": "roll call please"}]}


@override_settings(SERPAPI_API_KEY="test-key")
class FindVideosTests(TestCase):
    def setUp(self):
        self.search, self.transcript = SEARCH, TRANSCRIPT
        self.requests = []

    def answer(self, request):
        self.requests.append(request.url.params["engine"])
        return httpx.Response(200, json=self.search if request.url.params["engine"] == "youtube" else self.transcript)

    def find(self):
        find_videos(httpx.Client(transport=httpx.MockTransport(self.answer)), report=lambda line: None)

    def test_saves_each_new_council_video_with_its_transcript_once(self):
        self.find()
        self.find()  # running it twice changes nothing

        saved = Document.objects.get()
        self.assertEqual((saved.kind, saved.title, saved.source), ("video", "Memphis City Council: December 8, 2026",
                                                                   "Memphis City Council"))
        self.assertEqual(saved.text, "[0:00] the meeting will come to order\n[0:04] roll call please")
        self.assertEqual(saved.date, timezone.localdate() - timedelta(days=6))
        self.assertEqual(self.requests, ["youtube", "youtube_video_transcript", "youtube"])

    def test_a_video_without_a_transcript_yet_is_tried_again(self):
        # A meeting streamed live: no captions yet.
        self.transcript = {"error": "YouTube Video Transcript hasn't returned any results"}
        self.find()
        self.assertIn("No transcript", Document.objects.get().problem)

        self.transcript = TRANSCRIPT
        self.find()

        saved = Document.objects.get()
        self.assertEqual((saved.text[:6], saved.problem), ("[0:00]", ""))

    def test_at_most_a_few_transcripts_a_run(self):
        self.search = {"video_results": [video(number) for number in range(MAX_NEW + 2)]}
        self.find()
        self.assertEqual(Document.objects.count(), MAX_NEW)


class PublishedOnTests(SimpleTestCase):
    def test_reads_youtubes_relative_dates(self):
        today = timezone.localdate()
        self.assertEqual(published_on("6d ago"), today - timedelta(days=6))
        self.assertEqual(published_on("2 weeks ago"), today - timedelta(days=14))
        self.assertEqual(published_on("1mo ago"), today - timedelta(days=30))
        self.assertEqual(published_on("3 hours ago"), today)
        self.assertIsNone(published_on(""))
