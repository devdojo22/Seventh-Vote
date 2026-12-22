"""Daily crawl, step 3: news stories that name a council member, for a person to read. Only the link, headline,
outlet and date are kept, never the article, and nothing goes into a dossier.

- Every run: the Local Memphis news feed (its robots.txt lists it for crawlers).
- Mondays, if SERPAPI_API_KEY is set: one Google News search per member through SerpAPI."""

import re
import xml.etree.ElementTree as ElementTree
from datetime import date, datetime

import httpx
from django.conf import settings

from council.models import Member
from crawler.download import START, fetch
from crawler.models import Document
from crawler.votes import SURNAMES

LOCAL_MEMPHIS_FEED = "https://www.localmemphis.com/feeds/googlenews"
SERPAPI_URL = "https://serpapi.com/search.json"


def serpapi(client: httpx.Client, **params) -> dict:
    """One SerpAPI search. Callers report only an error's type, so the key is never shown."""
    response = client.get(SERPAPI_URL, params={**params, "api_key": settings.SERPAPI_API_KEY}, timeout=120)
    response.raise_for_status()
    return response.json()


def member_names() -> dict[str, str]:
    """{slug: "Jerri Green"}, without "Dr." or "Jr.", as the news writes them."""
    names = dict(Member.objects.filter(slug__in=SURNAMES).order_by("slug").values_list("slug", "name"))
    return {slug: re.sub(r"^Dr\.\s+|,?\s+(Jr|Sr)\.?$", "", name).strip() for slug, name in names.items()}


def members_in(title: str, names: dict[str, str]) -> list[str]:
    """Members a headline names: by full name, or by surname if it is about the council."""
    about_council = "council" in title.lower()
    return [slug for slug, name in names.items()
            if name.lower() in title.lower()
            or (about_council and re.search(rf"\b{re.escape(SURNAMES[slug])}\b", title))]


def about_someone_else(slug: str, text: str) -> bool:
    """Edmund Ford Jr., the council member's son, is in the news too."""
    return slug == "edmund-ford-sr" and bool(re.search(r"\bFord,? Jr\b", text)) \
        and not re.search(r"\bFord,? Sr\b", text)


def save(url, title, outlet, published, slugs, snippet="") -> bool:
    """Saves a story once, under every member it names. Not stories before START, nor obituaries."""
    slugs = [slug for slug in slugs if not about_someone_else(slug, f"{title} {snippet}")]
    if not slugs or not url.startswith("https://") or (published and published < START) \
            or re.search(r"\bobituary\b", title, re.IGNORECASE):
        return False
    story, created = Document.objects.get_or_create(url=url[:2000], defaults={
        "kind": Document.Kind.NEWS, "title": title, "source": outlet[:200], "date": published, "members": slugs,
        "text": snippet})
    if not created and set(slugs) - set(story.members):  # found again, for another member
        story.members = sorted(set(story.members) | set(slugs))
        story.save(update_fields=["members"])
    return created


def read_local_memphis(client: httpx.Client, report=print) -> None:
    answer = fetch(client, LOCAL_MEMPHIS_FEED, "xml")
    if answer["outcome"] != "downloaded":
        report(f"Couldn't read the Local Memphis news feed: {answer['reason']}")
        return
    try:
        stories = ElementTree.fromstring(answer["body"]).findall(".//{*}url")
    except ElementTree.ParseError:
        report("Couldn't read the Local Memphis news feed: not a news feed")
        return
    names, new = member_names(), 0
    for story in stories:
        title = story.findtext(".//{*}title") or ""
        published = story.findtext(".//{*}publication_date") or ""
        new += save(story.findtext("{*}loc") or "", title, story.findtext(".//{*}name") or "Local Memphis",
                    a_date(published[:10], "%Y-%m-%d"), members_in(title, names))
    report(f"Local Memphis news: {new} new stories naming a member")


def search_news(client: httpx.Client, report=print) -> None:
    """Google News through SerpAPI: one search per member."""
    new = 0
    try:
        for slug, name in member_names().items():
            query = f'"{name}" Memphis' + (' -"Ford Jr"' if slug == "edmund-ford-sr" else "")  # about_someone_else
            for story in serpapi(client, engine="google_news", q=query).get("news_results", []):
                new += save(story.get("link", ""), story.get("title", ""), (story.get("source") or {}).get("name", ""),
                            a_date(story.get("date", "")[:10], "%m/%d/%Y"),  # "12/16/2026, 08:00 AM, +0000 UTC"
                            [slug], story.get("snippet", ""))
    except (httpx.HTTPError, ValueError) as error:
        report(f"Couldn't search Google News through SerpAPI: {type(error).__name__}")  # never the key
    report(f"Google News: {new} new stories naming a member")


def a_date(text: str, pattern: str) -> date | None:
    try:
        return datetime.strptime(text, pattern).date()
    except ValueError:
        return None
