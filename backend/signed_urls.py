"""Short-lived download grants for links that cannot send an Authorization header (feature 06).

Token format: base64url(JSON {"f": file_id, "u": user_id, "exp": unix_seconds}) + "." + base64url(HMAC-SHA256).
A grant is not a login credential and is never stored. Whoever uses it must still pass the file's access
check, so a leaked link only works for its file, for its user, and for a few minutes.
"""

import base64
import hashlib
import hmac
import json
import logging
import os
import secrets
import time
from typing import Optional

logger = logging.getLogger(__name__)

DEFAULT_TTL_SECONDS = 300
_fallback_secret: Optional[bytes] = None


def _secret() -> bytes:
    global _fallback_secret
    configured = os.getenv("UNITRACK_HMAC_SECRET", "").strip()
    if configured:
        return configured.encode("utf-8")
    # Without a configured secret, grants still work but stop working after a restart.
    if _fallback_secret is None:
        logger.warning("UNITRACK_HMAC_SECRET is not set; download links will not survive a restart.")
        _fallback_secret = secrets.token_bytes(32)
    return _fallback_secret


def _b64_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64_decode(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def _sign(payload_b64: str) -> str:
    digest = hmac.new(_secret(), payload_b64.encode("ascii"), hashlib.sha256).digest()
    return _b64_encode(digest)


def make_download_token(
    file_id: str,
    user_id: str,
    ttl_seconds: int = DEFAULT_TTL_SECONDS,
    now: Optional[float] = None,
) -> str:
    issued_at = time.time() if now is None else now
    body = json.dumps(
        {"f": file_id, "u": user_id, "exp": int(issued_at + ttl_seconds)},
        separators=(",", ":"),
    )
    payload = _b64_encode(body.encode("utf-8"))
    return f"{payload}.{_sign(payload)}"


def verify_download_token(token: str, file_id: str, now: Optional[float] = None) -> Optional[str]:
    """Returns the user id the grant was issued to, or None if the token is malformed, forged, expired, or for another file."""
    if not token or token.count(".") != 1:
        return None
    payload, signature = token.split(".")
    try:
        expected = _sign(payload)
    except UnicodeEncodeError:
        return None
    if not hmac.compare_digest(expected, signature):
        return None
    try:
        data = json.loads(_b64_decode(payload))
    except (ValueError, TypeError):
        return None
    if not isinstance(data, dict) or data.get("f") != file_id:
        return None
    user_id = data.get("u")
    expires_at = data.get("exp")
    if not isinstance(user_id, str) or not isinstance(expires_at, int):
        return None
    current = time.time() if now is None else now
    if current >= expires_at:
        return None
    return user_id


def signing_key() -> bytes:
    """The HMAC key shared with other keyed hashes (feature 10 uses it for anonymous poll voter hashes)."""
    return _secret()
