"""Daily crawl, step 4 (Mondays, if SERPAPI_API_KEY is set): the council's meeting videos on YouTube and their
transcripts, through SerpAPI. One search, then one transcript per new video, at most MAX_NEW a run.

Only the details and the transcript (YouTube's captions, often by machine) are kept, and nothing goes into a
dossier."""

import re
from datetime import date, timedelta

import httpx
from django.utils import timezone

from crawler.models import Document
from crawler.news import serpapi

SEARCH = "Memphis City Council meeting"
NEWEST_FIRST = "CAI="  # YouTube's "sort by upload date"
MAX_NEW = 3
DAYS_PER = (("y", 365), ("mo", 30), ("w", 7), ("d", 1))  # "1y", "2mo", "3 weeks", "6d"; minutes and hours: today


def find_videos(client: httpx.Client, report=print) -> None:
    new = 0
    try:
        for video in serpapi(client, engine="youtube", search_query=SEARCH, sp=NEWEST_FIRST).get("video_results", []):
            title, url = video.get("title", ""), video.get("link", "")
            channel = (video.get("channel") or {}).get("name", "")
            # A video saved without a transcript is tried again: a live stream gets its captions later.
            if not is_council_video(title, channel) or not video.get("video_id") \
                    or Document.objects.filter(url=url).exclude(text="").exists():
                continue
            if new == MAX_NEW:
                break
            answer = serpapi(client, engine="youtube_video_transcript", v=video["video_id"])
            transcript = "\n".join(f"[{line.get('start_time_text', '')}] {line.get('snippet', '')}"
                                   for line in answer.get("transcript", []))
            Document.objects.update_or_create(url=url, defaults=dict(
                kind=Document.Kind.VIDEO, title=title, source=channel[:200],
                date=published_on(video.get("published_date", "")), text=transcript, read_at=timezone.now(),
                problem="" if transcript else f"No transcript: {answer.get('error', 'the video has no captions')}"))
            new += 1
    except (httpx.HTTPError, ValueError) as error:
        report(f"Couldn't search YouTube through SerpAPI: {type(error).__name__}")  # never the key
    report(f"YouTube: {new} council meeting videos read (new, or tried again for a transcript)")


def is_council_video(title: str, channel: str) -> bool:
    """The council's own channel only (another channel's "Council Meeting" was Memphis, Michigan)."""
    return channel.strip().lower() == "memphis city council"


def published_on(text: str) -> date | None:
    """ "6d ago", "2 weeks ago" -> about that day: YouTube's search gives no exact date."""
    found = re.search(r"(\d+)\s*([a-z]+)", text.lower())
    if not found:
        return None
    count, unit = int(found.group(1)), found.group(2)
    days = next((days for start, days in DAYS_PER if unit.startswith(start)), 0)
    return timezone.localdate() - timedelta(days=count * days)
