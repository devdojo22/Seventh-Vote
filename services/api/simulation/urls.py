from django.urls import path
from simulation import views

urlpatterns = [
    path("simulations", views.SimulationCreateView.as_view(), name="simulation-create"),  # M4/04
    path("simulations/threshold", views.ThresholdView.as_view(), name="simulation-threshold"),  # M6
    path("simulations/<uuid:run_id>",views.SimulationDetailView.as_view(), name="simulation-detail"),  # M4/04
    path("simulations/<uuid:run_id>/retry", views.SimulationRetryView.as_view(), name="simulation-retry"),  # M4
    path("simulations/<uuid:run_id>/comparison", views.SimulationComparisonView.as_view(),
         name="simulation-comparison"),  # M5/05
]
