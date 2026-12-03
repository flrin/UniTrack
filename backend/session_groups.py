"""Sibling resolver for consolidated lectures (roadmap §3.7).

A lecture ("Curs") is one class for every subgroup, so each subgroup has its own ClassSession row.
The siblings share subject, start and end time, and frequency. Writes store the canonical id, which
is the smallest sibling id. Reads and membership checks expand to every sibling.
"""

from typing import List

from sqlalchemy import func
from sqlalchemy.orm import Session

from models import ClassSession
from utils import ensure_utc

LECTURE_TYPE = "curs"


def _is_lecture(session: ClassSession) -> bool:
    return (session.class_type or "").strip().lower() == LECTURE_TYPE


def get_sibling_session_ids(db: Session, session: ClassSession) -> List[str]:
    """Every session id that is the same lecture, sorted. Always contains `session.id`."""
    if not _is_lecture(session):
        return [session.id]

    subject = session.subject.strip().lower()
    start = ensure_utc(session.start_time)
    end = ensure_utc(session.end_time)
    frequency = (session.frequency or "").strip()

    candidates = (
        db.query(ClassSession)
        .filter(
            func.lower(ClassSession.class_type) == LECTURE_TYPE,
            func.lower(func.trim(ClassSession.subject)) == subject,
        )
        .all()
    )
    ids = {session.id}
    for candidate in candidates:
        if candidate.id == session.id or not _is_lecture(candidate):
            continue
        if ensure_utc(candidate.start_time) != start or ensure_utc(candidate.end_time) != end:
            continue
        if (candidate.frequency or "").strip() != frequency:
            continue
        ids.add(candidate.id)
    return sorted(ids)


def canonical_session_id(db: Session, session: ClassSession) -> str:
    return min(get_sibling_session_ids(db, session))
