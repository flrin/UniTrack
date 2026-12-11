"""Pure helpers for the bonus-point ledger (feature 07).

Nothing here touches the database, so the rules (class-type normalisation, rounding, per-subject
rollups, subject de-duplication) can be tested directly. The endpoints live in main.py.
"""

from dataclasses import dataclass, field
from typing import Dict, Iterable, List, Optional, Tuple

CLASS_TYPES: Tuple[str, ...] = ("Curs", "Seminar", "Laborator", "Other")
ROUND_DIGITS = 4


def normalize_class_type(raw: Optional[str]) -> str:
    """Maps a timetable class type onto the ledger's fixed set: Curs, Seminar, Laborator or Other."""
    value = (raw or "").strip().lower()
    if value in ("curs", "course", "lecture"):
        return "Curs"
    if value == "seminar":
        return "Seminar"
    if value in ("laborator", "lab"):
        return "Laborator"
    return "Other"


def round_points(value: float) -> float:
    """Rounds a point sum and turns -0.0 into 0.0, so IEEE-754 drift never reaches the API."""
    return round(float(value), ROUND_DIGITS) + 0.0


def subject_key(subject: str) -> str:
    return subject.strip().lower()


def unique_subjects(names: Iterable[Optional[str]]) -> List[str]:
    """De-duplicates subject names case-insensitively, keeps the first casing, sorts alphabetically."""
    seen: Dict[str, str] = {}
    for name in names:
        if not name or not name.strip():
            continue
        seen.setdefault(subject_key(name), name.strip())
    return sorted(seen.values(), key=lambda item: item.casefold())


@dataclass
class SubjectTotals:
    subject: str
    total: float = 0.0
    breakdown: Dict[str, float] = field(default_factory=dict)


def rollup_by_subject(rows: Iterable[Tuple[str, str, float]]) -> Dict[str, SubjectTotals]:
    """Sums (subject, class_type, points) rows per subject, keyed by `subject_key`.

    Rounding happens once at the end, not per addition, so 0.25 + 0.5 stays exactly 0.75.
    """
    totals: Dict[str, SubjectTotals] = {}
    for subject, class_type, points in rows:
        key = subject_key(subject)
        item = totals.get(key)
        if item is None:
            item = totals[key] = SubjectTotals(subject=subject.strip())
        item.total += points
        item.breakdown[class_type] = item.breakdown.get(class_type, 0.0) + points

    for item in totals.values():
        item.total = round_points(item.total)
        item.breakdown = {class_type: round_points(value) for class_type, value in item.breakdown.items()}
    return totals
