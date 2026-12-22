import calendar
from datetime import date

import numpy as np
from django.conf import settings
from pgvector.django import CosineDistance
from ai.embeddings import DossierEmbedder
from ai.models import DossierEmbedding
from council.models import DatePrecision, KeyRecord
from crawler.dossiers import ROLL_CALL

ISSUE_POSITION = "issue_position"
KEY_RECORD = "key_record"


def known_before(record, cutoff):
    """Whether a key record's whole dated period (day, month or year) ends before `cutoff`.
    False for a record with no date or an unknown precision."""
    if record.date is None or record.date_precision == DatePrecision.UNKNOWN:
        return False
    if record.date_precision == DatePrecision.YEAR:
        end = date(record.date.year, 12, 31)
    elif record.date_precision == DatePrecision.MONTH:
        end = date(record.date.year, record.date.month,
                   calendar.monthrange(record.date.year, record.date.month)[1])
    else:
        end = record.date
    return end < cutoff


def find_evidence(version, agenda_text, k=None, agenda_embedding=None, *, topic=None, diverse=False, cutoff=None,
                  exclude_terms=()):
    """The k pieces of this dossier version closest to the agenda text, best first
    (k defaults to SIMULATION_EVIDENCE_COUNT).

    agenda_embedding: the agenda text already embedded, to embed it once when searching several versions
    topic:   a category id; the member's issue position on it is added as one extra piece if not already found
    diverse: pick by maximal marginal relevance (most_relevant_and_diverse) instead of closest-first
    cutoff:  a date, for evaluations: only key records known_before() it can be found, and no topic is added
    exclude_terms: pieces containing any of these (case ignored) are skipped

    Crawled roll-call votes take at most half of the k places, so they don't push out what the team wrote.
    Each piece gets a `score` (1 = same meaning, 0 = unrelated) and `pinned` (True for the topic's position)."""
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
    if cutoff is not None:
        dated = [str(r.lineage_id) for r in KeyRecord.objects.filter(version=version) if known_before(r, cutoff)]
        closest_first = closest_first.filter(kind=KEY_RECORD, source_id__in=dated)
    for term in exclude_terms:
        closest_first = closest_first.exclude(text__icontains=term)
    written = closest(closest_first.exclude(text__contains=ROLL_CALL), k, diverse)
    votes = closest(closest_first.filter(text__contains=ROLL_CALL), max(k // 2, k - len(written)), diverse)
    pieces = sorted(written[:k - len(votes)] + votes, key=lambda piece: (piece.distance, piece.id))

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


def closest(pieces, k, diverse):
    """The first k pieces of a closest-first queryset, or with `diverse`, k picked from the closest pool by MMR."""
    if not diverse:
        return list(pieces[:k])
    pool = list(pieces[:max(k, settings.SIMULATION_EVIDENCE_POOL)])
    return most_relevant_and_diverse(pool, k, settings.SIMULATION_EVIDENCE_DIVERSITY)


def most_relevant_and_diverse(pool, k, relevance_weight):
    """Maximal marginal relevance: takes k pieces from `pool` (closest-first) one at a time, each time the best

        relevance_weight * closeness - (1 - relevance_weight) * (highest similarity to a piece already taken)

    so near-repeats lose their place to pieces that say something else. Weight 1.0 is plain closest-first.
    Ties go to the closer piece."""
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
