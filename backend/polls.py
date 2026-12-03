"""Pure rules for live polls and pop quizzes (feature 10). No database access, so the scoring is unit-testable.

- Polls are ungraded. Quizzes are graded per response and roll into the subject's continuous score.
- A voter hash is an HMAC over the poll and the student. It keeps one vote per student even when the
  response is stored anonymously (`user_id` NULL).
"""

import hashlib
import hmac
from datetime import datetime, timedelta
from typing import Iterable, List, Optional, Sequence, Tuple

from signed_urls import signing_key

MIN_OPTIONS = 2
MAX_OPTIONS = 8
MAX_QUIZ_POINTS = 100.0
MIN_CUSTOM_DURATION = 15
MAX_DURATION = 1800
MIN_EXTEND_SECONDS = 10
MAX_EXTEND_SECONDS = 600
# A closed quiz can be reopened for this long, for a teacher who closed it by mistake.
REOPEN_WINDOW_SECONDS = 120


def voter_hash(poll_id: str, user_id: str) -> str:
    """HMAC-SHA256 over a domain-separated string. It cannot be precomputed from a list of student ids."""
    message = f"poll:{poll_id}:{user_id}".encode("utf-8")
    return hmac.new(signing_key(), message, hashlib.sha256).hexdigest()


def compute_expires_at(opened_at: datetime, duration_seconds: Optional[int]) -> Optional[datetime]:
    if duration_seconds is None:
        return None
    return opened_at + timedelta(seconds=duration_seconds)


def is_expired(expires_at: Optional[datetime], now: datetime) -> bool:
    return expires_at is not None and now > expires_at


def score_quiz(
    selection_mode: str,
    partial_credit: bool,
    correct_ids: Iterable[str],
    selected_ids: Iterable[str],
    max_points: float,
) -> Tuple[float, bool]:
    """Returns (points_earned, is_correct) for one quiz response.

    single choice: all or nothing. multi choice without partial credit: all or nothing.
    multi choice with partial credit: (correct picked - wrong picked) / correct count, floored at zero.
    """
    correct = set(correct_ids)
    selected = set(selected_ids)
    if not correct:
        return 0.0, False
    exact = selected == correct
    if selection_mode == "single_choice":
        return (max_points if exact and len(selected) == 1 else 0.0), exact and len(selected) == 1
    if not partial_credit:
        return (max_points if exact else 0.0), exact
    correct_picked = len(selected & correct)
    wrong_picked = len(selected - correct)
    fraction = max(0.0, (correct_picked - wrong_picked) / len(correct))
    return round(fraction * max_points, 2), exact


def option_counts(option_ids: Sequence[str], responses: Iterable[Sequence[str]]) -> Tuple[dict, int]:
    """Per-option respondent counts (a multi-choice response counts once per option) and the total responses."""
    counts = {option_id: 0 for option_id in option_ids}
    total = 0
    for selected in responses:
        total += 1
        for option_id in set(selected):
            if option_id in counts:
                counts[option_id] += 1
    return counts, total


def percentage(count: int, total: int) -> float:
    return round(count / total * 100.0, 1) if total else 0.0


def validate_duration(duration_seconds: Optional[int]) -> Optional[int]:
    """None means manual close. Otherwise 15 seconds to 30 minutes. Raises ValueError with a user-facing message."""
    if duration_seconds is None:
        return None
    if not MIN_CUSTOM_DURATION <= duration_seconds <= MAX_DURATION:
        raise ValueError(f"The timer must be between {MIN_CUSTOM_DURATION} seconds and {MAX_DURATION // 60} minutes")
    return duration_seconds
