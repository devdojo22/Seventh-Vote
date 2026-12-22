from datetime import date
from unittest.mock import patch

import httpx
from django.test import TestCase, override_settings

from council.models import Member
from crawler.models import Document
from crawler.news import read_local_memphis, save, search_news

FEED = b"""<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">
<url><loc>https://www.localmemphis.com/article/news/local/green-blight/1</loc><news:news>
<news:publication><news:name>WATN - Local 24</news:name></news:publication>
<news:publication_date>2026-12-16</news:publication_date>
<news:title><![CDATA[Councilwoman Green pushes new blight plan]]></news:title></news:news></url>
<url><loc>https://www.localmemphis.com/article/news/local/green-space/2</loc><news:news>
<news:publication><news:name>WATN - Local 24</news:name></news:publication>
<news:publication_date>2026-12-16</news:publication_date>
<news:title><![CDATA[New green space opens downtown]]></news:title></news:news></url>
</urlset>"""

SERPAPI = {"news_results": [{"title": "Smiley on the budget", "link": "https://dailymemphian.com/article/1",
                             "source": {"name": "Daily Memphian"}, "date": "12/15/2026, 08:00 AM, +0000 UTC"}]}


class NewsTests(TestCase):
    def setUp(self):
        for slug, name in (("jerri-green", "Jerri Green"), ("jb-smiley-jr", "JB Smiley, Jr.")):
            Member.objects.create(workspace_id="11111111-1111-4111-8111-111111111111", slug=slug, name=name,
                                  initials="X", created_by="11111111-1111-4111-8111-111111111111")
        self.requests = []
        self.client = httpx.Client(transport=httpx.MockTransport(
            lambda request: self.requests.append(request) or httpx.Response(200, json=SERPAPI)))

    def test_keeps_feed_stories_that_name_a_member_once(self):
        feed = {"outcome": "downloaded", "body": FEED, "etag": "", "last_modified": "", "reason": ""}
        with patch("crawler.news.fetch", return_value=feed):
            read_local_memphis(self.client, report=lambda line: None)
            read_local_memphis(self.client, report=lambda line: None)  # running it twice changes nothing

        story = Document.objects.get()
        self.assertEqual((story.kind, story.title, story.members, story.date, story.source),
                         ("news", "Councilwoman Green pushes new blight plan", ["jerri-green"], date(2026, 12, 16),
                          "WATN - Local 24"))

    @override_settings(SERPAPI_API_KEY="test-key")
    def test_searches_google_news_for_each_member(self):
        search_news(self.client, report=lambda line: None)

        self.assertEqual(len(self.requests), 2)  # one search per member
        self.assertEqual(self.requests[0].url.params["engine"], "google_news")
        story = Document.objects.get(members=["jb-smiley-jr", "jerri-green"])  # found in both searches
        self.assertEqual((story.source, story.date), ("Daily Memphian", date(2026, 12, 15)))

    def test_a_story_about_edmund_ford_jr_is_not_about_the_council_member(self):
        self.assertFalse(save("https://example.com/1", "Edmund Ford Jr. ordered to report to prison", "WREG",
                              None, ["edmund-ford-sr"]))
        self.assertFalse(save("https://example.com/2", "Ex-commissioner sentenced", "WREG", None, ["edmund-ford-sr"],
                              snippet="Former Shelby County Commissioner Edmund Ford, Jr. was sentenced"))
        self.assertTrue(save("https://example.com/3", "Councilman Edmund Ford Sr. on his son Ford Jr.", "WREG",
                             None, ["edmund-ford-sr"]))

    def test_a_story_found_for_two_members_is_saved_once_under_both(self):
        url = "https://dailymemphian.com/article/2"
        self.assertTrue(save(url, "Council budget fight", "Daily Memphian", date(2026, 6, 10), ["jerri-green"]))
        self.assertFalse(save(url, "Council budget fight", "Daily Memphian", date(2026, 6, 10), ["jb-smiley-jr"]))

        self.assertEqual(Document.objects.get().members, ["jb-smiley-jr", "jerri-green"])

    def test_old_stories_and_obituaries_are_not_kept(self):
        self.assertFalse(save("https://example.com/1", "Great Homes: A Chickasaw Gardens Treasure", "Memphis Magazine",
                              date(2017, 3, 27), ["jerri-green"]))
        self.assertFalse(save("https://example.com/2", "Barbara McDonald Obituary - Memphis, TN", "Legacy.com",
                              date(2025, 3, 6), ["jerri-green"]))
        self.assertFalse(Document.objects.exists())

    @override_settings(SERPAPI_API_KEY="test-key")
    def test_the_search_for_edmund_ford_sr_leaves_out_his_son(self):
        Member.objects.create(workspace_id="11111111-1111-4111-8111-111111111111", slug="edmund-ford-sr",
                              name="Edmund Ford, Sr.", initials="EF", created_by="11111111-1111-4111-8111-111111111111")

        search_news(self.client, report=lambda line: None)

        self.assertEqual(self.requests[0].url.params["q"], '"Edmund Ford" Memphis -"Ford Jr"')
        self.assertEqual(self.requests[1].url.params["q"], '"JB Smiley" Memphis')

    @override_settings(SERPAPI_API_KEY="test-key")
    def test_a_failed_search_never_shows_the_key(self):
        client = httpx.Client(transport=httpx.MockTransport(lambda request: httpx.Response(401)))
        said = []
        search_news(client, report=said.append)
        self.assertNotIn("test-key", " ".join(said))
        self.assertIn("Couldn't search Google News through SerpAPI: HTTPStatusError", said[0])
