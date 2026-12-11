"""Office hours booking (feature 14). Pure helpers: no database or request access.

A teacher's weekly block is cut into fixed 15-minute appointments in campus local time. Every slot is
stored and compared in UTC. Local times that do not exist on a spring-forward day are skipped, and an
ambiguous fall-back time takes its first occurrence.
"""

import re
from datetime import date, datetime, time, timedelta, timezone
from typing import List, Optional, Tuple
from zoneinfo import ZoneInfo

SLOT_MINUTES = 15
AGENDA_MIN = 5
AGENDA_MAX = 400
LOCATION_TYPES = ("in_person", "online")

_HHMM = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")


def parse_local_time(value: str) -> time:
    """"HH:MM" as a time of day. Raises ValueError for anything else."""
    match = _HHMM.match((value or "").strip())
    if not match:
        raise ValueError("Times must use the HH:MM format")
    return time(int(match.group(1)), int(match.group(2)))


def _minutes(value: time) -> int:
    return value.hour * 60 + value.minute


def validate_window(start_local: str, end_local: str) -> Tuple[time, time]:
    """A block must hold at least one 15-minute slot, so it must end at least 15 minutes after it starts."""
    start = parse_local_time(start_local)
    end = parse_local_time(end_local)
    if _minutes(end) - _minutes(start) < SLOT_MINUTES:
        raise ValueError("An office-hours block must be at least 15 minutes long")
    return start, end


def slot_starts_for_day(start: time, end: time, day: date, tz: ZoneInfo) -> List[datetime]:
    """The UTC starts of the 15-minute slots that fall on one campus day, in order."""
    starts: List[datetime] = []
    cursor = _minutes(start)
    limit = _minutes(end)
    while cursor + SLOT_MINUTES <= limit:
        local = datetime(day.year, day.month, day.day, cursor // 60, cursor % 60)
        aware = local.replace(tzinfo=tz)  # fold=0: the first occurrence of an ambiguous time
        round_trip = aware.astimezone(timezone.utc).astimezone(tz).replace(tzinfo=None)
        if round_trip == local:  # a local time that does not exist comes back shifted, so it is skipped
            starts.append(aware.astimezone(timezone.utc))
        cursor += SLOT_MINUTES
    return starts


def upcoming_slot_starts(
    start: time,
    end: time,
    weekday: int,
    from_day: date,
    days: int,
    tz: ZoneInfo,
    now: datetime,
) -> List[datetime]:
    """Future slot starts (UTC) for a block over `days` campus days from `from_day`."""
    starts: List[datetime] = []
    for offset in range(days):
        day = from_day + timedelta(days=offset)
        if day.weekday() != weekday:
            continue
        starts.extend(slot for slot in slot_starts_for_day(start, end, day, tz) if slot > now)
    return starts


def slot_end(start_utc: datetime) -> datetime:
    return start_utc + timedelta(minutes=SLOT_MINUTES)


def location_detail(location_type: str, room: Optional[str], building_name: Optional[str], meeting_url: Optional[str]) -> str:
    """What students see as the place: a room with its building, or the meeting link."""
    if location_type == "online":
        return meeting_url or ""
    label = room or ""
    return f"{label} ({building_name})" if building_name else label


def clean_agenda(note: str) -> str:
    """The agenda note, trimmed. Raises ValueError when it is too short or too long."""
    cleaned = (note or "").strip()
    if len(cleaned) < AGENDA_MIN:
        raise ValueError(f"The agenda note needs at least {AGENDA_MIN} characters")
    if len(cleaned) > AGENDA_MAX:
        raise ValueError(f"The agenda note can have at most {AGENDA_MAX} characters")
    return cleaned


def _escape(text: str) -> str:
    """RFC 5545 text escaping."""
    return (
        text.replace("\\", "\\\\")
        .replace(";", "\\;")
        .replace(",", "\\,")
        .replace("\r\n", "\\n")
        .replace("\n", "\\n")
    )


def _fold(line: str, limit: int = 75) -> str:
    """RFC 5545 line folding: continuation lines start with one space."""
    if len(line) <= limit:
        return line
    parts = [line[:limit]]
    rest = line[limit:]
    while rest:
        parts.append(" " + rest[: limit - 1])
        rest = rest[limit - 1 :]
    return "\r\n".join(parts)


def _utc_stamp(value: datetime) -> str:
    return value.astimezone(timezone.utc).strftime("%Y%m%dT%H%M%SZ")


def build_booking_ics(
    *,
    booking_id: str,
    slot_start: datetime,
    teacher_name: str,
    student_name: str,
    location: str,
    agenda: str,
    cancelled: bool,
    now: datetime,
) -> str:
    """A single-event RFC 5545 calendar invite for one consultation."""
    description = f"Agenda: {agenda}"
    if cancelled:
        description += "\nThis consultation was cancelled."
    lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//UniTrack//Office Hours//EN",
        "CALSCALE:GREGORIAN",
        "METHOD:REQUEST",
        "BEGIN:VEVENT",
        f"UID:office-hour-{booking_id}@unitrack",
        f"DTSTAMP:{_utc_stamp(now)}",
        f"DTSTART:{_utc_stamp(slot_start)}",
        f"DTEND:{_utc_stamp(slot_end(slot_start))}",
        f"SUMMARY:{_escape(f'Office Hours: {teacher_name} & {student_name}')}",
        f"LOCATION:{_escape(location)}",
        f"DESCRIPTION:{_escape(description)}",
        f"STATUS:{'CANCELLED' if cancelled else 'CONFIRMED'}",
        "END:VEVENT",
        "END:VCALENDAR",
    ]
    return "\r\n".join(_fold(line) for line in lines) + "\r\n"
