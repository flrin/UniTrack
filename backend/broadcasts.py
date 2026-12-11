"""Effective schedule values derived from teacher broadcasts (feature 05).

Three override groups, each an ordered history: room (`room_change`), delay (`delayed_start`), and
cancellation (`cancelled`). The effective value of a group is the newest non-deleted override with
`apply_schedule_override=True`. When none is left, the scraped ClassSession value applies. Because the
values are derived at read time, deleting a broadcast reverts its effect with no stored state to fix up.
"""

from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Dict, List, Optional, Sequence, Set, Tuple

from sqlalchemy.orm import Session

from models import Classroom, ClassSession, SessionBroadcast
from room_availability import BusySlot
from session_groups import get_sibling_session_ids
from utils import campus_day_window_utc, ensure_utc, to_campus_time

BROADCAST_CATEGORIES = ("general", "room_change", "delayed_start", "cancelled")
BROADCAST_HISTORY_DAYS = 7


@dataclass(frozen=True)
class EffectiveState:
    room: Optional[str]
    building_name: str
    target_lat: float
    target_lng: float
    delay_minutes: int
    is_cancelled: bool
    latest_broadcast: Optional[SessionBroadcast]


def active_overrides(db: Session, class_ids: Sequence[str]) -> List[SessionBroadcast]:
    """Non-deleted, schedule-changing broadcasts for the given sessions, oldest first."""
    return (
        db.query(SessionBroadcast)
        .filter(
            SessionBroadcast.class_session_id.in_(list(class_ids)),
            SessionBroadcast.is_deleted.is_(False),
            SessionBroadcast.apply_schedule_override.is_(True),
        )
        .order_by(SessionBroadcast.created_at, SessionBroadcast.id)
        .all()
    )


def effective_state(
    db: Session,
    session: ClassSession,
    sibling_ids: Optional[Sequence[str]] = None,
) -> EffectiveState:
    ids = list(sibling_ids) if sibling_ids is not None else get_sibling_session_ids(db, session)
    overrides = active_overrides(db, ids)

    room_override = next(
        (b for b in reversed(overrides) if b.category == "room_change" and b.new_room),
        None,
    )
    delay_override = next(
        (b for b in reversed(overrides) if b.category == "delayed_start" and (b.delay_minutes or 0) > 0),
        None,
    )
    cancel_override = next((b for b in reversed(overrides) if b.category == "cancelled"), None)

    room = (session.room or "").strip() or None
    building_name = session.building_name
    target_lat = session.target_lat
    target_lng = session.target_lng
    if room_override is not None:
        room = room_override.new_room.strip()
        classroom = db.get(Classroom, room)
        if classroom is not None:
            building_name = classroom.building_name
            target_lat = classroom.target_lat
            target_lng = classroom.target_lng

    latest = (
        db.query(SessionBroadcast)
        .filter(
            SessionBroadcast.class_session_id.in_(ids),
            SessionBroadcast.is_deleted.is_(False),
        )
        .order_by(SessionBroadcast.created_at.desc(), SessionBroadcast.id.desc())
        .first()
    )

    return EffectiveState(
        room=room,
        building_name=building_name,
        target_lat=target_lat,
        target_lng=target_lng,
        delay_minutes=int(delay_override.delay_minutes) if delay_override is not None else 0,
        is_cancelled=cancel_override is not None,
        latest_broadcast=latest,
    )


def effective_times(session: ClassSession, state: EffectiveState) -> Tuple[datetime, datetime]:
    """Shift start and end by the delay. The duration is kept (§4.3 of the roadmap)."""
    delta = timedelta(minutes=state.delay_minutes)
    return ensure_utc(session.start_time) + delta, ensure_utc(session.end_time) + delta


def effective_signature(state: EffectiveState) -> Tuple[Optional[str], int, bool]:
    """What a student or occupancy view sees. Used to tell whether a deletion changed anything."""
    return state.room, state.delay_minutes, state.is_cancelled


def _minute_of_day(value: datetime) -> int:
    local = to_campus_time(ensure_utc(value))
    return local.hour * 60 + local.minute


def _norm(value: Optional[str]) -> str:
    return (value or "").strip().lower()


def apply_overrides_to_busy_slots(
    db: Session,
    busy_by_room: Dict[str, List[BusySlot]],
    day,
) -> Dict[str, List[BusySlot]]:
    """Moves the template busy intervals of today's overridden sessions.

    The template is weekly and knows nothing about one-off changes, so for each overridden session on
    `day`: the template slot in the scraped room is dropped (unless the class is only delayed or moved
    away from that room), the new room gets a busy slot at the effective times, and a cancelled class
    gets no busy slot. Mutates and returns `busy_by_room`.
    """
    window_start, window_end = campus_day_window_utc(day, days=1)
    overridden_ids: Set[str] = {
        row[0]
        for row in db.query(SessionBroadcast.class_session_id)
        .join(ClassSession, ClassSession.id == SessionBroadcast.class_session_id)
        .filter(
            ClassSession.start_time >= window_start,
            ClassSession.start_time < window_end,
            SessionBroadcast.is_deleted.is_(False),
            SessionBroadcast.apply_schedule_override.is_(True),
        )
        .distinct()
        .all()
    }
    if not overridden_ids:
        return busy_by_room

    day_sessions = (
        db.query(ClassSession)
        .filter(ClassSession.start_time >= window_start, ClassSession.start_time < window_end)
        .all()
    )
    removed: Set[Tuple[str, str, int]] = set()
    added: Set[Tuple[str, str, int]] = set()
    for session in day_sessions:
        sibling_ids = get_sibling_session_ids(db, session)
        if not overridden_ids.intersection(sibling_ids):
            continue
        state = effective_state(db, session, sibling_ids)
        subject = _norm(session.subject)
        start_min = _minute_of_day(session.start_time)
        end_min = _minute_of_day(session.end_time)

        original_room = (session.room or "").strip()
        remove_key = (_norm(original_room), subject, start_min)
        if original_room and remove_key not in removed:
            removed.add(remove_key)
            busy_by_room[original_room] = [
                slot
                for slot in busy_by_room.get(original_room, [])
                if not (_norm(slot.subject) == subject and slot.start_minute == start_min)
            ]

        if state.is_cancelled or not state.room:
            continue
        shift = state.delay_minutes
        add_key = (_norm(state.room), subject, start_min + shift)
        if add_key in added:
            continue
        added.add(add_key)
        busy_by_room.setdefault(state.room, []).append(
            BusySlot(
                room_code=state.room,
                start_minute=start_min + shift,
                end_minute=end_min + shift,
                subject=session.subject,
            )
        )
    return busy_by_room
