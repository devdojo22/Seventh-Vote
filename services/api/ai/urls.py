from django.urls import path

from ai.views import EvidenceSearchView

urlpatterns = [
    path("dossiers/<str:ref>/evidence-search", EvidenceSearchView.as_view(), name="dossier-evidence-search"),
]
