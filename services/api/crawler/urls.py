from django.urls import path

from crawler import views

urlpatterns = [
    path("agenda-items", views.AgendaItemsView.as_view(), name="agenda-items"),
    path("vote-numbers/<str:slug>", views.VoteNumbersView.as_view(), name="vote-numbers"),
]
