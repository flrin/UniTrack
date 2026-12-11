"""Microsoft Entra ID sign-in for UBB's Microsoft 365 tenant (OpenID Connect, authorization code + PKCE).

Students sign in with @stud.ubbcluj.ro, teachers with @ubbcluj.ro. The tenant enforces MFA. The ID token
is checked for signature (RS256 via the tenant's JWKS), issuer, audience, tenant id, nonce, expiry and,
unless UNITRACK_ENTRA_REQUIRE_MFA is off, the `mfa` method in `amr`.

Configuration (environment):
- UNITRACK_ENTRA_TENANT_ID, UNITRACK_ENTRA_CLIENT_ID, UNITRACK_ENTRA_CLIENT_SECRET: required.
- UNITRACK_ENTRA_REDIRECT_URI: must match the app registration exactly.
  Default http://localhost:8000/api/auth/entra/callback.
- UNITRACK_LOGIN_RETURN_URLS: comma-separated exact URLs the browser may be sent back to after sign-in.
- UNITRACK_ENTRA_REQUIRE_MFA: default on.
"""

import base64
import hashlib
import hmac
import logging
import os
import secrets
import time
from dataclasses import dataclass
from typing import Any, Dict, Optional, Tuple
from urllib.parse import urlencode

import httpx
import jwt

import session_tokens

logger = logging.getLogger(__name__)

LOGIN_HOST = "https://login.microsoftonline.com"
STATE_TTL_SECONDS = 600
LINK_TTL_SECONDS = 900
JWKS_TTL_SECONDS = 3600
SCOPES = "openid profile email"
STUDENT_DOMAIN = "stud.ubbcluj.ro"
TEACHER_DOMAIN = "ubbcluj.ro"
DEFAULT_REDIRECT_URI = "http://localhost:8000/api/auth/entra/callback"
DEFAULT_RETURN_URLS = (
    "http://localhost:5173/auth/callback",
    "http://127.0.0.1:5173/auth/callback",
    "com.unitrack.student://auth/callback",
)

_jwks_cache: Dict[str, Tuple[float, Dict[str, Any]]] = {}


class EntraError(Exception):
    """Sign-in failed. The message is safe to show the user."""


class EntraNotConfigured(EntraError):
    pass


@dataclass(frozen=True)
class EntraConfig:
    tenant_id: str
    client_id: str
    client_secret: str
    redirect_uri: str
    require_mfa: bool

    @property
    def issuer(self) -> str:
        return f"{LOGIN_HOST}/{self.tenant_id}/v2.0"


@dataclass(frozen=True)
class EntraIdentity:
    oid: str
    email: str
    role: str


def load_config() -> EntraConfig:
    tenant = os.getenv("UNITRACK_ENTRA_TENANT_ID", "").strip()
    client = os.getenv("UNITRACK_ENTRA_CLIENT_ID", "").strip()
    secret = os.getenv("UNITRACK_ENTRA_CLIENT_SECRET", "").strip()
    if not (tenant and client and secret):
        raise EntraNotConfigured("Microsoft sign-in is not configured on this server")
    return EntraConfig(
        tenant_id=tenant,
        client_id=client,
        client_secret=secret,
        redirect_uri=os.getenv("UNITRACK_ENTRA_REDIRECT_URI", DEFAULT_REDIRECT_URI).strip(),
        require_mfa=os.getenv("UNITRACK_ENTRA_REQUIRE_MFA", "1").strip().lower() not in {"0", "false", "no", "off"},
    )


def allowed_return_urls() -> set:
    raw = os.getenv("UNITRACK_LOGIN_RETURN_URLS", "")
    urls = [url.strip() for url in raw.split(",") if url.strip()] or list(DEFAULT_RETURN_URLS)
    return set(urls)


def role_for_email(email: str) -> Optional[str]:
    if "@" not in email:
        return None
    domain = email.rsplit("@", 1)[1].lower()
    if domain == STUDENT_DOMAIN:
        return "student"
    if domain == TEACHER_DOMAIN:
        return "teacher"
    return None


def _b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _pkce_verifier(state_id: str) -> str:
    # Derived from the server secret, so the verifier is never sent to Microsoft or the browser.
    return session_tokens.derive_b64(f"pkce:{state_id}")


def begin_login(config: EntraConfig, return_url: str) -> str:
    """The Microsoft authorize URL. Also sets the signed `state` that carries the return URL and nonce."""
    if return_url not in allowed_return_urls():
        raise EntraError("This return address is not allowed")
    state_id = secrets.token_urlsafe(16)
    nonce = secrets.token_urlsafe(16)
    challenge = _b64url(hashlib.sha256(_pkce_verifier(state_id).encode("ascii")).digest())
    state = session_tokens.encode(
        {"sid": state_id, "nonce": nonce, "ret": return_url},
        session_tokens.STATE_TYP,
        STATE_TTL_SECONDS,
    )
    query = urlencode(
        {
            "client_id": config.client_id,
            "response_type": "code",
            "redirect_uri": config.redirect_uri,
            "response_mode": "query",
            "scope": SCOPES,
            "state": state,
            "nonce": nonce,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
        }
    )
    return f"{LOGIN_HOST}/{config.tenant_id}/oauth2/v2.0/authorize?{query}"


def read_state(state: str) -> Optional[Dict[str, Any]]:
    """The state claims, or None. The return URL is checked again here, so a forged state can't redirect anywhere."""
    claims = session_tokens.decode(state, session_tokens.STATE_TYP)
    if claims is None or claims.get("ret") not in allowed_return_urls():
        return None
    return claims


def complete_login(config: EntraConfig, code: str, state: str) -> Tuple[EntraIdentity, str]:
    claims = read_state(state)
    if claims is None:
        raise EntraError("The sign-in link expired. Start again from the login page.")
    token_response = _post_form(
        f"{LOGIN_HOST}/{config.tenant_id}/oauth2/v2.0/token",
        {
            "grant_type": "authorization_code",
            "client_id": config.client_id,
            "client_secret": config.client_secret,
            "code": code,
            "redirect_uri": config.redirect_uri,
            "code_verifier": _pkce_verifier(claims["sid"]),
        },
    )
    id_token = token_response.get("id_token")
    if not isinstance(id_token, str):
        raise EntraError("Microsoft did not return an identity")
    identity = verify_id_token(id_token, config, expected_nonce=claims["nonce"])
    return identity, claims["ret"]


def verify_id_token(id_token: str, config: EntraConfig, expected_nonce: str) -> EntraIdentity:
    try:
        header = jwt.get_unverified_header(id_token)
    except jwt.PyJWTError as exc:
        raise EntraError("Microsoft returned an unreadable identity") from exc
    if header.get("alg") != "RS256" or not header.get("kid"):
        raise EntraError("Microsoft returned an unexpected identity signature")

    key = _signing_key(config.tenant_id, header["kid"])
    if key is None:
        raise EntraError("Microsoft identity signature could not be verified")
    try:
        claims = jwt.decode(
            id_token,
            key=key,
            algorithms=["RS256"],
            audience=config.client_id,
            issuer=config.issuer,
            options={"require": ["exp", "iat", "iss", "aud", "sub"]},
        )
    except jwt.PyJWTError as exc:
        raise EntraError("Microsoft identity was rejected") from exc

    if claims.get("tid") != config.tenant_id:
        raise EntraError("This Microsoft account is not part of the UBB tenant")
    if not hmac.compare_digest(str(claims.get("nonce", "")), expected_nonce):
        raise EntraError("Microsoft identity does not match this sign-in")
    if config.require_mfa and "mfa" not in (claims.get("amr") or []):
        raise EntraError("Multi-factor authentication is required to sign in")

    oid = claims.get("oid")
    email = str(claims.get("preferred_username") or claims.get("email") or "").strip().lower()
    if not isinstance(oid, str) or not oid:
        raise EntraError("Microsoft did not return an account id")
    role = role_for_email(email)
    if role is None:
        raise EntraError("Use your @stud.ubbcluj.ro or @ubbcluj.ro account")
    return EntraIdentity(oid=oid, email=email, role=role)


def _signing_key(tenant_id: str, kid: str) -> Optional[Any]:
    keys = _jwks(tenant_id, force=False).get("keys", [])
    match = next((key for key in keys if key.get("kid") == kid), None)
    if match is None:
        # Keys rotate. An unknown kid may be a new key, so refetch once.
        keys = _jwks(tenant_id, force=True).get("keys", [])
        match = next((key for key in keys if key.get("kid") == kid), None)
    if match is None:
        return None
    return jwt.PyJWK(match).key


def _jwks(tenant_id: str, force: bool) -> Dict[str, Any]:
    cached = _jwks_cache.get(tenant_id)
    if cached and not force and time.time() - cached[0] < JWKS_TTL_SECONDS:
        return cached[1]
    data = _get_json(f"{LOGIN_HOST}/{tenant_id}/discovery/v2.0/keys")
    _jwks_cache[tenant_id] = (time.time(), data)
    return data


def _get_json(url: str) -> Dict[str, Any]:
    try:
        response = httpx.get(url, timeout=10.0)
        response.raise_for_status()
        return response.json()
    except (httpx.HTTPError, ValueError) as exc:
        logger.warning("Microsoft request failed: %s", exc)
        raise EntraError("Could not reach Microsoft sign-in, try again") from exc


def _post_form(url: str, data: Dict[str, str]) -> Dict[str, Any]:
    try:
        response = httpx.post(url, data=data, timeout=10.0)
    except httpx.HTTPError as exc:
        logger.warning("Microsoft token request failed: %s", exc)
        raise EntraError("Could not reach Microsoft sign-in, try again") from exc
    if response.status_code != 200:
        logger.warning("Microsoft token endpoint returned %s", response.status_code)
        raise EntraError("Microsoft sign-in was not completed, try again")
    try:
        return response.json()
    except ValueError as exc:
        raise EntraError("Microsoft returned an unreadable response") from exc


def make_link_token(identity: EntraIdentity) -> str:
    """Proves a Microsoft sign-in to POST /api/auth/entra/link. Short-lived, and it carries no user id."""
    return session_tokens.encode(
        {"oid": identity.oid, "role": identity.role, "email": identity.email},
        session_tokens.LINK_TYP,
        LINK_TTL_SECONDS,
    )


def read_link_token(token: str) -> Optional[Dict[str, Any]]:
    claims = session_tokens.decode(token, session_tokens.LINK_TYP)
    if claims is None or not isinstance(claims.get("oid"), str) or claims.get("role") not in {"student", "teacher"}:
        return None
    return claims
