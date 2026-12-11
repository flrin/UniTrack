"""Exam and retake rules (feature 13). Pure helpers, no database access.

Exams are a schedule of their own. They never feed the attendance heartbeat, so checking in never depends on them.
"""

import re
from typing import Iterable, Optional, Sequence

EXAM_TYPES = ("Exam", "Retake", "Colocviu")
RETAKE_POOL = "retake_pool"
OPTIONAL_SCOPE = "optional"

_SCOPE_TOKEN = re.compile(
    r"^(optional|retake_pool|[A-Za-z]{1,10}\d|\d{3}(/[12])?|\d{3}-\d{3})$",
    re.IGNORECASE,
)
_RANGE = re.compile(r"^(\d{3})-(\d{3})$")
_GROUP = re.compile(r"^\d{3}/[12]$")
_BASE = re.compile(r"^\d{3}$")
_YEAR = re.compile(r"^[A-Za-z]{1,10}\d$")

# Lower rank wins when a student matches more than one seat split: exact group, base group, range, year code.
RANK_GROUP, RANK_BASE, RANK_RANGE, RANK_YEAR = 0, 1, 2, 3


def is_valid_scope(scope: str) -> bool:
    """A target scope is `optional`, `retake_pool`, a group (933/1), a base group (933), a range (931-932), or a year code (IE3)."""
    return bool(_SCOPE_TOKEN.match((scope or "").strip()))


def split_tokens(label: str) -> list:
    """The comma-separated tokens of a seat label. Parenthesised notes such as `(A-M)` are for display only."""
    cleaned = re.sub(r"\([^)]*\)", "", label or "")
    return [token.strip() for token in cleaned.split(",") if token.strip()]


def token_rank(token: str, student_group: str, base_group: str, year_code: Optional[str]) -> Optional[int]:
    """How well a token matches the student, or None when it does not match."""
    text = token.strip()
    if _GROUP.match(text):
        return RANK_GROUP if text.lower() == (student_group or "").strip().lower() else None
    if _BASE.match(text):
        return RANK_BASE if base_group and text == base_group else None
    range_match = _RANGE.match(text)
    if range_match:
        low, high = int(range_match.group(1)), int(range_match.group(2))
        if base_group and base_group.isdigit() and low <= high and low <= int(base_group) <= high:
            return RANK_RANGE
        return None
    if _YEAR.match(text):
        return RANK_YEAR if year_code and text.lower() == year_code.lower() else None
    return None


def resolve_seat(
    seat_splits: Iterable[dict],
    student_group: str,
    base_group: str,
    year_code: Optional[str],
) -> Optional[str]:
    """The room for this student, from the best-matching split, or None when no split names them."""
    best_rank: Optional[int] = None
    best_room: Optional[str] = None
    for split in seat_splits or []:
        for token in split_tokens(str(split.get("label", ""))):
            rank = token_rank(token, student_group, base_group, year_code)
            if rank is None:
                continue
            if best_rank is None or rank < best_rank:
                best_rank = rank
                best_room = str(split.get("room") or "") or None
    return best_room


def seconds_until(start_ms: float, now_ms: float) -> int:
    """Whole seconds until the start, never negative. Zero once the exam has begun."""
    return max(0, int((start_ms - now_ms) // 1000))
