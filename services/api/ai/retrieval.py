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
    """Whether a key record certainly happened before `cutoff` (a date): its whole dated period (the day, month or
    year its date_precision gives) ends before the cutoff. A record without a date, or of unknown precision, can't
    be shown to, so it is not."""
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
    """The k pieces of this dossier version closest to the agenda text, best first; k defaults to
    settings.SIMULATION_EVIDENCE_COUNT. Pass `agenda_embedding` (DossierEmbedder.embed_question of the same text)
    when searching several versions for one agenda, so the text is embedded once.

    topic:   a category id. The member's issue position on that topic (the piece whose source_id is the topic) is
             added after the k pieces as one more, unless the search already found it. It never takes the place of
             a found piece, so there are at most k + 1 pieces, and none twice.
    diverse: choose the k pieces by maximal marginal relevance (see most_relevant_and_diverse) instead of plain
             closest-first. Off, the default, is the original search.

    cutoff:  a date, for an evaluation against a past vote (simulation.evaluation): only key records that
             known_before() the cutoff can be found. Every other piece (quotes, issue positions, profile, style,
             bloc) has no date, so none of them can, and no topic issue position is added. None, the default,
             searches everything.
    exclude_terms: pieces whose text contains any of these (case ignored) can't be found, e.g. the result of the
             vote being evaluated.

    The votes the crawler added from the minutes (their text has "Roll call: ") take at most half of the k places,
    so the hundred or more of them a member has don't push out what the team wrote; either kind fills the places
    the other can't.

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
    """The k pieces of a closest-first queryset to take: the first k, or with `diverse`, k chosen from the
    SIMULATION_EVIDENCE_POOL closest by maximal marginal relevance."""
    if not diverse:
        return list(pieces[:k])
    pool = list(pieces[:max(k, settings.SIMULATION_EVIDENCE_POOL)])
    return most_relevant_and_diverse(pool, k, settings.SIMULATION_EVIDENCE_DIVERSITY)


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
