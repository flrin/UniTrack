"""Elective review rules (feature 12). Pure helpers, no database access.

A student may review an optional course only after it is verified, by one of three paths: a teacher verifies them,
a seeded completion exists, or they reached the attendance threshold. Reviews are anonymous on the way out.
"""

import os
from collections import Counter
from typing import Iterable, List, Optional, Sequence

EXAM_FORMATS = ("Written", "Oral", "Project", "Continuous", "Mixed")
REVIEW_MAX_COMMENT = 800
DEFAULT_MIN_ATTENDANCE = 7

METHOD_ATTENDANCE = "attendance"
METHOD_TEACHER = "teacher"
BADGE_ATTENDANCE = "Attendance-Verified"
BADGE_TEACHER = "Teacher-Verified"


def min_attendance() -> int:
    """Regular Present classes needed for automatic verification. `ELECTIVE_REVIEW_MIN_ATTENDANCE`, at least 1."""
    raw = os.getenv("ELECTIVE_REVIEW_MIN_ATTENDANCE", "").strip()
    if not raw:
        return DEFAULT_MIN_ATTENDANCE
    try:
        return max(1, int(raw))
    except ValueError:
        return DEFAULT_MIN_ATTENDANCE


def badge_for_method(verification_method: str) -> str:
    return BADGE_TEACHER if verification_method == METHOD_TEACHER else BADGE_ATTENDANCE


def average_rating(values: Sequence[int]) -> Optional[float]:
    """One decimal place, or None when nobody has rated yet."""
    if not values:
        return None
    return round(sum(values) / len(values), 1)


def recommend_percent(flags: Sequence[bool]) -> Optional[float]:
    if not flags:
        return None
    return round(100.0 * sum(1 for flag in flags if flag) / len(flags), 1)


def common_exam_formats(formats: Iterable[str], limit: int = 3) -> List[str]:
    """The most reported formats first. Ties break alphabetically so the order is stable."""
    counts = Counter(formats)
    ranked = sorted(counts.items(), key=lambda item: (-item[1], item[0]))
    return [name for name, _ in ranked[:limit]]
