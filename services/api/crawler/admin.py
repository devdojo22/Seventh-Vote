from django.contrib import admin

from crawler.models import CrawlRun, Document


class ReadOnlyAdmin(admin.ModelAdmin):
    """The crawler's record of what it found: viewable here, changed only by the crawler."""

    def has_add_permission(self, request, obj=None):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False


@admin.register(CrawlRun)
class CrawlRunAdmin(ReadOnlyAdmin):
    list_display = ["started_at", "finished_at", "status"]
    list_filter = ["status"]


@admin.register(Document)
class DocumentAdmin(ReadOnlyAdmin):
    list_display = ["date", "kind", "title", "source", "problem"]
    list_filter = ["kind"]
    search_fields = ["title", "url", "problem"]
