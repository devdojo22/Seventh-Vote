"""M4/05: the agenda item sent to POST /api/simulations."""

from rest_framework import serializers

from ai.llm import DISTRICT_IMPACTS, FISCAL_IMPACTS


class AgendaContextSerializer(serializers.Serializer):
    """Item details from the Session form. All optional: the Prep page sends none of them."""

    actionType = serializers.CharField(required=False, allow_blank=True, max_length=200)
    fiscalImpact = serializers.ChoiceField(required=False, choices=list(FISCAL_IMPACTS))
    mayorPriority = serializers.BooleanField(required=False)
    districtImpact = serializers.ChoiceField(required=False, choices=list(DISTRICT_IMPACTS))
    districts = serializers.ListField(
        required=False, child=serializers.CharField(max_length=100), max_length=50
    )
    committee = serializers.CharField(required=False, allow_blank=True, max_length=300)
    committeeChair = serializers.CharField(required=False, allow_blank=True, max_length=300)

    def validate(self, data):
        specific = data.get("districtImpact") == "specific"
        if specific and not data.get("districts"):
            raise serializers.ValidationError({"districts": "Choose the affected districts."})
        if "districts" in data and not specific:
            raise serializers.ValidationError(
                {"districts": "Districts only apply when the district impact is specific seats."}
            )
        return data


class AgendaSerializer(serializers.Serializer):
    title = serializers.CharField(max_length=500, error_messages={"blank": "Add an agenda item with a title."})
    description = serializers.CharField(
        max_length=20000, error_messages={"blank": "Add a description of the agenda item."}
    )
    category = serializers.CharField(required=False, allow_blank=True, max_length=200)
    # The category's id (e.g. "budget_taxes"), matched against the topic of the member's issue positions.
    # `category` above is only its display label.
    categoryId = serializers.RegexField(
        r"^[a-z0-9_]{1,100}$", required=False,
        error_messages={"invalid": "Category id must be lowercase letters, digits and underscores."},
    )
    ask = serializers.CharField(required=False, allow_blank=True, max_length=100)
    # Council members sponsoring the item, by name or slug. Sponsor phrases in the title or description
    # ("Sponsors: Green and Cooper-Sutton") are found too (simulation.sponsors).
    sponsors = serializers.ListField(
        required=False, child=serializers.CharField(max_length=200), max_length=20
    )
    context = AgendaContextSerializer(required=False)


class ThresholdQuerySerializer(serializers.Serializer):
    """M6: the query of GET /api/simulations/threshold, the attendance the Session form has so far."""

    present = serializers.IntegerField(min_value=0)
    recused = serializers.IntegerField(min_value=0, default=0)
    actionRule = serializers.CharField(required=False)
