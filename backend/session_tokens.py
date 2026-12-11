"""Signed tokens for sign-in (HS256 JWTs, PyJWT).

Three kinds, told apart by the `typ` claim so one kind can never be used as another:
- session: the Bearer token for the API and WebSocket. Carries `sub` (the user id) and `ver`, which must
  match `users.token_version`. Logout bumps that number, so older sessions stop working at once.
- state: the `state` value sent to Microsoft and returned to the callback. Short-lived.
- link: proves a Microsoft sign-in that is not yet tied to a user row. Short-lived.

The key comes from UNITRACK_SESSION_SECRET. Without it a random key is used and sessions end on restart.
"""

import base64
import hashlib
import hmac
import logging
import os
import secrets
import time
from typing import Any, Dict, Optional

import jwt

logger = logging.getLogger(__name__)

SESSION_TYP = "session"
STATE_TYP = "state"
LINK_TYP = "link"
DEFAULT_SESSION_HOURS = 24
_ALGORITHM = "HS256"
_fallback_secret: Optional[str] = None


def _secret() -> str:
    global _fallback_secret
    configured = os.getenv("UNITRACK_SESSION_SECRET", "").strip()
    if configured:
        return configured
    if _fallback_secret is None:
        logger.warning("UNITRACK_SESSION_SECRET is not set; sessions will end when the server restarts.")
        _fallback_secret = secrets.token_urlsafe(48)
    return _fallback_secret


def session_lifetime_seconds() -> int:
    """UNITRACK_SESSION_HOURS, default 24. The native background tracker needs a longer lifetime (720 is a month)."""
    raw = os.getenv("UNITRACK_SESSION_HOURS", str(DEFAULT_SESSION_HOURS)).strip()
    try:
        hours = int(raw)
    except ValueError:
        hours = DEFAULT_SESSION_HOURS
    return max(1, hours) * 3600


def derive_bytes(label: str) -> bytes:
    """A server-only secret for one purpose, such as the PKCE verifier. It never leaves the server."""
    return hmac.new(_secret().encode("utf-8"), label.encode("utf-8"), hashlib.sha256).digest()


def derive_b64(label: str) -> str:
    return base64.urlsafe_b64encode(derive_bytes(label)).rstrip(b"=").decode("ascii")


def encode(claims: Dict[str, Any], typ: str, ttl_seconds: int, now: Optional[int] = None) -> str:
    issued_at = int(now if now is not None else _now())
    body = {**claims, "typ": typ, "iat": issued_at, "exp": issued_at + ttl_seconds}
    return jwt.encode(body, _secret(), algorithm=_ALGORITHM)


def decode(token: str, typ: str) -> Optional[Dict[str, Any]]:
    """Returns the claims, or None when the token is malformed, forged, expired, or of another kind."""
    if not token:
        return None
    try:
        claims = jwt.decode(
            token,
            _secret(),
            algorithms=[_ALGORITHM],
            options={"require": ["exp", "iat"]},
        )
    except jwt.PyJWTError:
        return None
    if not isinstance(claims, dict) or claims.get("typ") != typ:
        return None
    return claims


def issue_session(user_id: str, token_version: int) -> str:
    return encode({"sub": user_id, "ver": token_version}, SESSION_TYP, session_lifetime_seconds())


def verify_session(token: str) -> Optional[Dict[str, Any]]:
    claims = decode(token, SESSION_TYP)
    if claims is None or not isinstance(claims.get("sub"), str) or not isinstance(claims.get("ver"), int):
        return None
    return claims


def _now() -> float:
    return time.time()
