"""Pure helpers for the lab demo queue (feature 09). No database access, so the rules are unit-testable.

Queue rules in one place:
- Presence: a student must be "Present" with a heartbeat in the last 120 seconds, or teacher-overridden.
- Positions: `position_order` only grows per session and is never renumbered. The shown position is a rank.
- Wait estimate: average of recent grading durations, defaulting to 5 minutes until two samples exist.
"""

import math
from datetime import datetime
from typing import Iterable, Optional

PRESENCE_FRESH_SECONDS = 120
VISIT_CHECKIN_WINDOW_MINUTES = 15
DEFAULT_GRADING_SECONDS = 300.0
MIN_SAMPLES_FOR_AVERAGE = 2
MIN_GRADING_SECONDS = 30.0
MAX_GRADING_SECONDS = 45 * 60.0
MIN_REMAINING_SECONDS = 60.0
RECENT_SAMPLE_LIMIT = 20
RECENT_DONE_LIMIT = 5

ACTIVE_STATUSES = ("waiting", "grading")
TICKET_STATUSES = ("waiting", "grading", "done", "cancelled")


def normalize_note(raw: Optional[str]) -> str:
    """Strips the note and rejects an empty one. Raises ValueError with a user-facing message."""
    note = (raw or "").strip()
    if not note:
        raise ValueError("A note is required when joining the queue")
    return note


def next_position_order(max_order: Optional[int]) -> int:
    """Monotonic order for a new or deferred ticket: one past the highest order the session has ever used."""
    return (max_order or 0) + 1


def grading_duration_seconds(called_at: Optional[datetime], completed_at: Optional[datetime]) -> Optional[float]:
    """Seconds between a ticket being called and completed. None when the pair is missing or implausible."""
    if called_at is None or completed_at is None:
        return None
    seconds = (completed_at - called_at).total_seconds()
    if seconds < MIN_GRADING_SECONDS or seconds > MAX_GRADING_SECONDS:
        return None
    return seconds


def average_grading_seconds(durations: Iterable[float]) -> float:
    """Mean of the samples, or the 5-minute default when there are fewer than two."""
    samples = [d for d in durations if d is not None]
    if len(samples) < MIN_SAMPLES_FOR_AVERAGE:
        return DEFAULT_GRADING_SECONDS
    return sum(samples) / len(samples)


def remaining_current_seconds(called_at: datetime, now: datetime, average_seconds: float) -> float:
    """How much longer the student being graded is expected to take. Never below one minute."""
    elapsed = (now - called_at).total_seconds()
    return max(MIN_REMAINING_SECONDS, average_seconds - elapsed)


def estimate_wait_minutes(
    tickets_ahead: int,
    average_seconds: float,
    remaining_current: Optional[float],
) -> int:
    """Minutes until a waiting ticket is called, given the waiting tickets ahead of it.

    `remaining_current` is the expected time left on the student being graded now, or None when nobody is.
    """
    if tickets_ahead <= 0 and remaining_current is None:
        return 0
    total = (remaining_current or 0.0) + max(0, tickets_ahead) * average_seconds
    return int(math.ceil(total / 60.0))


def is_within_presence_window(last_seen_seconds_ago: Optional[float]) -> bool:
    return last_seen_seconds_ago is not None and last_seen_seconds_ago <= PRESENCE_FRESH_SECONDS
