"""Anonymous Q&A wall rules (feature 11). Pure helpers, no database access.

A question never stores its author. The only link to a student is a keyed digest that blocks a second upvote,
and the server never returns it. Anonymous here means "never shown", not "unlinkable by the server".
"""

import hashlib
import hmac
from datetime import datetime

from signed_urls import signing_key

QA_MIN_LENGTH = 3
QA_MAX_LENGTH = 500


def normalize_body(text: str) -> str:
    """Strips the question and checks its length. Raises ValueError with a message the API can show."""
    cleaned = (text or "").strip()
    if len(cleaned) < QA_MIN_LENGTH:
        raise ValueError(f"A question needs at least {QA_MIN_LENGTH} characters")
    if len(cleaned) > QA_MAX_LENGTH:
        raise ValueError(f"A question can have at most {QA_MAX_LENGTH} characters")
    return cleaned


def voter_digest(question_id: str, user_id: str) -> str:
    """HMAC-SHA256 with the `qa:` prefix, so it can never match a poll voter hash (`poll:` prefix)."""
    message = f"qa:{question_id}:{user_id}".encode("utf-8")
    return hmac.new(signing_key(), message, hashlib.sha256).hexdigest()


def wall_sort_key(is_pinned: bool, is_answered: bool, upvote_count: int, created_at: datetime) -> tuple:
    """The wall's order: pinned first, then unanswered, then most upvoted, then newest.

    Pass timezone-aware datetimes so the timestamps compare the same way for every row.
    """
    return (not is_pinned, is_answered, -upvote_count, -created_at.timestamp())
