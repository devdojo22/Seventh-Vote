import numpy as np
from django.conf import settings
from pgvector.django import CosineDistance
from ai.embeddings import DossierEmbedder
from ai.models import DossierEmbedding

ISSUE_POSITION = "issue_position"


def find_evidence(version, agenda_text, k=None, agenda_embedding=None, *, topic=None, diverse=False):
    """The k pieces of this dossier version closest to the agenda text, best first; k defaults to
    settings.SIMULATION_EVIDENCE_COUNT. Pass `agenda_embedding` (DossierEmbedder.embed_question of the same text)
    when searching several versions for one agenda, so the text is embedded once.

    topic:   a category id. The member's issue position on that topic (the piece whose source_id is the topic) is
             added after the k pieces as one more, unless the search already found it. It never takes the place of
             a found piece, so there are at most k + 1 pieces, and none twice.
    diverse: choose the k pieces by maximal marginal relevance (see most_relevant_and_diverse) instead of plain
             closest-first. Off, the default, is the original search.

    Each piece gets a `score` (1 = same meaning, 0 = unrelated) and `pinned` (True for the topic's issue position,
    whether it was added or already found)."""
    k = settings.SIMULATION_EVIDENCE_COUNT if k is None else k
    embedder = DossierEmbedder()
    if not DossierEmbedding.objects.filter(dossier_version=version).exists():
        embedder.embed_version(version)

    if agenda_embedding is None:
        agenda_embedding = embedder.embed_question(agenda_text)

    closest_first = (
        DossierEmbedding.objects
        .filter(dossier_version=version)
        .annotate(distance=CosineDistance("embedding", agenda_embedding))
        .order_by("distance", "id")  # id breaks ties, so the same data always gives the same evidence order
    )
    if diverse:
        pool = list(closest_first[:max(k, settings.SIMULATION_EVIDENCE_POOL)])
        pieces = most_relevant_and_diverse(pool, k, settings.SIMULATION_EVIDENCE_DIVERSITY)
    else:
        pieces = list(closest_first[:k])

    for piece in pieces:
        piece.pinned = False
    if topic:
        position = closest_first.filter(kind=ISSUE_POSITION, source_id=topic).first()
        if position is not None:
            found = next((piece for piece in pieces if piece.pk == position.pk), None)
            if found is None:
                pieces.append(position)
                found = position
            found.pinned = True

    for piece in pieces:
        piece.score = round(1 - piece.distance, 3)
    return pieces


def most_relevant_and_diverse(pool, k, relevance_weight):
    """Maximal marginal relevance: takes k pieces from `pool` (closest-first, each with its `distance` to the
    agenda) one at a time, each time the one with the best

        relevance_weight * (closeness to the agenda) - (1 - relevance_weight) * (its highest similarity to a piece
        already taken)

    so near-repeats of a taken piece lose their place to the next closest piece that says something else.
    relevance_weight 1.0 gives the plain closest-first order. Ties go to the closer piece, so the same data always
    gives the same choice. This makes room for other evidence; it can't tell whether that evidence agrees or not."""
    if len(pool) <= k:
        return list(pool)

    vectors = np.array([np.asarray(piece.embedding, dtype=float) for piece in pool])
    # An all-zero vector (e.g. from empty text) stays zero instead of becoming NaN: it then resembles nothing.
    vectors /= np.maximum(np.linalg.norm(vectors, axis=1, keepdims=True), 1e-12)
    similarity = vectors @ vectors.T
    closeness = np.array([1.0 - piece.distance for piece in pool])

    taken: list[int] = []
    left = list(range(len(pool)))
    while left and len(taken) < k:
        def value(i: int) -> float:
            repeat = max(similarity[i, j] for j in taken) if taken else 0.0
            return relevance_weight * closeness[i] - (1 - relevance_weight) * repeat

        best = max(left, key=value)  # max keeps the first of equal values: the closer piece
        taken.append(best)
        left.remove(best)
    return [pool[i] for i in taken]
