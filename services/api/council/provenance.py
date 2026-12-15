"""How a source's name shows where its link really leads, so a reader can tell an official record from a
generated summary or an unverified copy. Only the name changes; the link is kept as it is."""

import re
from urllib.parse import urlsplit

AI_SUMMARY = "AI-generated meeting summary, not an official record"
UNVERIFIED_COPY = "[link is a beaconjournal.com copy; publisher attribution not verified]"

# Hosts whose pages are machine-written summaries of meetings, not the meeting record itself.
_AI_SUMMARY_HOSTS = {"citizenportal.ai"}
# Hosts that republish other papers' stories, where the credited publisher has not been checked.
_UNVERIFIED_COPY_HOSTS = {"beaconjournal.com"}
# "Citizen Portal" with an optional "(detail)", e.g. "Citizen Portal (Plant Road parcel debate, April 2025)".
_CITIZEN_PORTAL = re.compile(r"Citizen Portal(?: \(([^)]*)\))?")
_OLD_AI_NOTE = "Citizen Portal (AI-generated meeting summary)"


def _host(url: str) -> str:
    host = (urlsplit(url).hostname or "") if url else ""
    return host.removeprefix("www.")


def source_name(name: str, url: str) -> str:
    """`name` with the provenance note its link needs. Applying it twice changes nothing."""
    name = name or ""
    host = _host(url or "")
    if host in _AI_SUMMARY_HOSTS:
        if AI_SUMMARY in name:
            return name
        name = name.replace(_OLD_AI_NOTE, "Citizen Portal")
        if _CITIZEN_PORTAL.search(name):
            return _CITIZEN_PORTAL.sub(
                lambda m: f"Citizen Portal ({AI_SUMMARY}; {m.group(1)})" if m.group(1) else f"Citizen Portal ({AI_SUMMARY})",
                name,
                count=1,
            )
        return f"{name} ({AI_SUMMARY})" if name else f"Citizen Portal ({AI_SUMMARY})"
    if host in _UNVERIFIED_COPY_HOSTS and UNVERIFIED_COPY not in name:
        return f"{name} {UNVERIFIED_COPY}" if name else UNVERIFIED_COPY
    return name
