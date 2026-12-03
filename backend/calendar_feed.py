"""RFC 5545 calendar serializer for the live `.ics` feed (feature 15). Pure: no database or request access.

Every line ends with CRLF, long lines are folded at 75 octets, and text values escape backslash, comma,
semicolon, and newline. Events carry stable UIDs, so calendar apps update an event instead of duplicating it.
"""

from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import List, Optional

PRODID = "-//UniTrack//UBB CS Schedule Feed//EN"
TIMEZONE = "Europe/Bucharest"
UID_DOMAIN = "unitrack.local"


def escape_text(value: str) -> str:
    """RFC 5545 section 3.3.11 text escaping."""
    return (
        value.replace("\\", "\\\\")
        .replace(";", "\\;")
        .replace(",", "\\,")
        .replace("\r\n", "\\n")
        .replace("\r", "\\n")
        .replace("\n", "\\n")
    )


def fold_line(line: str, limit: int = 75) -> str:
    """Folds a content line at `limit` characters. Continuation lines begin with one space."""
    if len(line) <= limit:
        return line
    parts = [line[:limit]]
    rest = line[limit:]
    while rest:
        parts.append(" " + rest[: limit - 1])
        rest = rest[limit - 1 :]
    return "\r\n".join(parts)


def utc_stamp(value: datetime) -> str:
    """A UTC date-time, as `YYYYMMDDTHHMMSSZ`."""
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc).strftime("%Y%m%dT%H%M%SZ")


@dataclass
class CalendarEvent:
    uid: str
    summary: str
    start: datetime
    end: datetime
    dtstamp: datetime
    location: str = ""
    description: str = ""
    categories: Optional[str] = None
    cancelled: bool = False
    sequence: int = 0
    last_modified: Optional[datetime] = None
    # Each alarm is the TRIGGER duration, for example "-PT15M" for 15 minutes before the start.
    alarms: List[str] = field(default_factory=list)


def _event_lines(event: CalendarEvent) -> List[str]:
    lines = [
        "BEGIN:VEVENT",
        f"UID:{escape_text(event.uid)}",
        f"DTSTAMP:{utc_stamp(event.dtstamp)}",
        f"DTSTART:{utc_stamp(event.start)}",
        f"DTEND:{utc_stamp(event.end)}",
        f"SUMMARY:{escape_text(event.summary)}",
    ]
    if event.location:
        lines.append(f"LOCATION:{escape_text(event.location)}")
    if event.description:
        lines.append(f"DESCRIPTION:{escape_text(event.description)}")
    if event.categories:
        lines.append(f"CATEGORIES:{escape_text(event.categories)}")
    lines.append(f"STATUS:{'CANCELLED' if event.cancelled else 'CONFIRMED'}")
    lines.append(f"SEQUENCE:{event.sequence}")
    if event.last_modified is not None:
        lines.append(f"LAST-MODIFIED:{utc_stamp(event.last_modified)}")
    for trigger in event.alarms:
        lines.extend(
            [
                "BEGIN:VALARM",
                "ACTION:DISPLAY",
                f"DESCRIPTION:{escape_text(event.summary)}",
                f"TRIGGER:{trigger}",
                "END:VALARM",
            ]
        )
    lines.append("END:VEVENT")
    return lines


def build_calendar(calendar_name: str, events: List[CalendarEvent]) -> str:
    """A full VCALENDAR document. Events are written in the order given."""
    lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        f"PRODID:{PRODID}",
        "CALSCALE:GREGORIAN",
        "METHOD:PUBLISH",
        f"X-WR-CALNAME:{escape_text(calendar_name)}",
        f"X-WR-TIMEZONE:{TIMEZONE}",
        "REFRESH-INTERVAL;VALUE=DURATION:PT1H",
        "X-PUBLISHED-TTL:PT1H",
    ]
    for event in events:
        lines.extend(_event_lines(event))
    lines.append("END:VCALENDAR")
    return "\r\n".join(fold_line(line) for line in lines) + "\r\n"
