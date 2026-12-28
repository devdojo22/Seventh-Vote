from django.contrib import admin
from django.contrib.staticfiles.views import serve
from django.urls import include, path, re_path

from core.views import api_not_found, health

handler500 = "core.views.server_error"

urlpatterns = [
    path("api/admin/", admin.site.urls),
    re_path(r"^api/static/(?P<path>.*)$", serve, {"insecure": True}),
    path("api/health", health),
    path("api/", include("council.urls")),
    path("api/", include("ai.urls")),
    path("api/", include("simulation.urls")),
    path("api/", include("crawler.urls")),
    re_path(r"^api/(?!admin$).*$", api_not_found),
]
