"""The crawler's two tables: CrawlRun (one daily run) and Document (an agenda, minutes, news story or meeting video).
Votes go into the dossiers (dossiers.py), not here. Public record, so no workspace."""

import uuid

from django.db import models


class CrawlRun(models.Model):
    """One run of crawl_council."""

    class Status(models.TextChoices):
        RUNNING = "running", "Running"
        DONE = "done", "Done"
        FAILED = "failed", "Failed"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    started_at = models.DateTimeField(auto_now_add=True)
    finished_at = models.DateTimeField(null=True, blank=True)
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.RUNNING)
    log = models.TextField(blank=True)  # what the run did, line by line

    class Meta:
        db_table = "crawl_runs"
        ordering = ["-started_at"]

    def __str__(self):
        return f"Crawl {self.started_at:%Y-%m-%d %H:%M} ({self.status})"


class Document(models.Model):
    """One thing collected. An agenda or minutes is known by its date, kind and title, not its link."""

    class Kind(models.TextChoices):
        AGENDA = "agenda", "Regular meeting agenda"
        MINUTES = "minutes", "Minutes"
        NEWS = "news", "News story"
        VIDEO = "video", "Meeting video"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    kind = models.CharField(max_length=10, choices=Kind.choices)
    date = models.DateField(null=True, blank=True, db_index=True)  # the meeting's date, or when it was published
    title = models.TextField()  # "Minutes", the agenda's name, a headline, a video's title
    url = models.URLField(max_length=2000, unique=True)
    source = models.CharField(max_length=200, blank=True)  # a story's outlet, a video's channel
    members = models.JSONField(default=list, blank=True)  # a story's: the members it names
    text = models.TextField(blank=True)  # PDF pages split by "\f", a transcript, or a story's snippet
    items = models.JSONField(default=list, blank=True)  # an agenda's items (crawler/agendas.py)

    file_hash = models.CharField(max_length=64, blank=True)  # PDFs: saved as SOURCE_FILES_DIR/<file_hash>.pdf
    etag = models.CharField(max_length=300, blank=True)
    last_modified = models.CharField(max_length=100, blank=True)
    checked_at = models.DateTimeField(null=True, blank=True)  # last download or check

    read_at = models.DateTimeField(null=True, blank=True)  # votes or items read; empty: read next run
    problem = models.TextField(blank=True)  # for a person to look at; empty when all is well
    found_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "crawl_documents"
        ordering = ["-date", "kind", "title"]

    def __str__(self):
        return f"{self.date} {self.title[:80]}"

    def pages(self) -> list[str]:
        return self.text.split("\f") if self.text else []
