from django.urls import path

from simulation import views

urlpatterns = [
    path("simulations", views.SimulationCreateView.as_view(), name="simulation-create"),
    path("simulations/threshold", views.ThresholdView.as_view(), name="simulation-threshold"),
    path("simulations/<uuid:run_id>", views.SimulationDetailView.as_view(), name="simulation-detail"),
    path("simulations/<uuid:run_id>/retry", views.SimulationRetryView.as_view(), name="simulation-retry"),
    path("simulations/<uuid:run_id>/comparison", views.SimulationComparisonView.as_view(),
         name="simulation-comparison"),
]
