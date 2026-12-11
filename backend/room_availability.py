"""Live room occupancy: which rooms are free at a campus-local moment.

Source of truth is the `RoomOccupancySlot` weekly template. Plan 05 (broadcast room moves) and
`delayed_start`/`cancelled` overrides will adjust these busy intervals once that feature lands.
"""

from dataclasses import dataclass
from typing import Dict, Iterable, List, Optional, Tuple

from sqlalchemy.orm import Session

from models import RoomOccupancySlot
from scraper import should_schedule_in_week

SOON_THRESHOLD_MINUTES = 15
REST_OF_DAY_WINDOW = 9999  # sort weight for "free until the end of the day"

# (start_minute, end_minute, subject of the slot that starts the merged block)
MergedInterval = Tuple[int, int, Optional[str]]


@dataclass(frozen=True)
class BusySlot:
    room_code: str
    start_minute: int
    end_minute: int
    subject: Optional[str] = None


@dataclass(frozen=True)
class Availability:
    status: str  # "free_now" | "free_soon"
    status_label: str
    free_at_minute: int  # now for free_now; the busy end for free_soon
    free_until_minute: Optional[int]  # next busy start; None = rest of the day
    free_in_minutes: Optional[int]  # free_soon only: minutes until free_at_minute
    free_for_minutes: Optional[int]  # from free_at_minute to free_until_minute; None = rest of day
    next_class_subject: Optional[str]

    @property
    def window_minutes(self) -> int:
        return self.free_for_minutes if self.free_for_minutes is not None else REST_OF_DAY_WINDOW


def format_minute_of_day(minute: int) -> str:
    return f"{minute // 60:02d}:{minute % 60:02d}"


def merge_busy_intervals(slots: Iterable[BusySlot]) -> List[MergedInterval]:
    """Merge overlapping or back-to-back slots of one room into busy blocks."""
    ordered = sorted(
        (slot for slot in slots if slot.end_minute > slot.start_minute),
        key=lambda slot: (slot.start_minute, slot.end_minute),
    )
    merged: List[MergedInterval] = []
    for slot in ordered:
        if merged and slot.start_minute <= merged[-1][1]:
            start, end, subject = merged[-1]
            merged[-1] = (start, max(end, slot.end_minute), subject)
        else:
            merged.append((slot.start_minute, slot.end_minute, slot.subject))
    return merged


def compute_availability(
    slots: Iterable[BusySlot],
    now_minute: int,
) -> Optional[Availability]:
    """
    Availability of one room at `now_minute` (minutes since local midnight).
    Returns None when the room is occupied for longer than SOON_THRESHOLD_MINUTES more.
    A room whose current block ends within the threshold is returned as `free_soon`; the caller
    drops those unless the client asked for them.
    """
    intervals = merge_busy_intervals(slots)
    current = next((iv for iv in intervals if iv[0] <= now_minute < iv[1]), None)

    if current is not None:
        remaining = current[1] - now_minute
        if remaining > SOON_THRESHOLD_MINUTES:
            return None
        free_at = current[1]
        following = next((iv for iv in intervals if iv[0] > free_at), None)
        until = following[0] if following is not None else None
        label = f"Free at {format_minute_of_day(free_at)} (in {remaining} min)"
        if until is not None:
            label += f" · until {format_minute_of_day(until)}"
        return Availability(
            status="free_soon",
            status_label=label,
            free_at_minute=free_at,
            free_until_minute=until,
            free_in_minutes=remaining,
            free_for_minutes=(until - free_at) if until is not None else None,
            next_class_subject=following[2] if following is not None else None,
        )

    following = next((iv for iv in intervals if iv[0] > now_minute), None)
    if following is None:
        return Availability(
            status="free_now",
            status_label="Free for rest of day",
            free_at_minute=now_minute,
            free_until_minute=None,
            free_in_minutes=None,
            free_for_minutes=None,
            next_class_subject=None,
        )
    free_for = following[0] - now_minute
    return Availability(
        status="free_now",
        status_label=f"Free until {format_minute_of_day(following[0])} ({free_for} min)",
        free_at_minute=now_minute,
        free_until_minute=following[0],
        free_in_minutes=None,
        free_for_minutes=free_for,
        next_class_subject=following[2],
    )


def load_busy_slots(
    db: Session,
    academic_year: int,
    semester: int,
    day_of_week: int,
    teaching_week: int,
) -> Dict[str, List[BusySlot]]:
    """Template slots of one weekday that apply in `teaching_week`, grouped by room."""
    rows = (
        db.query(RoomOccupancySlot)
        .filter(
            RoomOccupancySlot.academic_year == academic_year,
            RoomOccupancySlot.semester == semester,
            RoomOccupancySlot.day_of_week == day_of_week,
        )
        .all()
    )
    busy: Dict[str, List[BusySlot]] = {}
    for row in rows:
        if not should_schedule_in_week(row.frequency, teaching_week):
            continue
        busy.setdefault(row.room_code, []).append(
            BusySlot(
                room_code=row.room_code,
                start_minute=row.start_minute,
                end_minute=row.end_minute,
                subject=row.subject,
            )
        )
    return busy
