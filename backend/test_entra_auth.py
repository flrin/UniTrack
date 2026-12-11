import json
import os
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch
from urllib.parse import parse_qs, urlparse

import jwt
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import entra_auth
import session_tokens
from database import Base, get_db
from main import app
from models import User

TENANT = "tenant-1"
CLIENT = "client-1"
RETURN_URL = "http://localhost:5173/auth/callback"
ENV = {
    "UNITRACK_ENTRA_TENANT_ID": TENANT,
    "UNITRACK_ENTRA_CLIENT_ID": CLIENT,
    "UNITRACK_ENTRA_CLIENT_SECRET": "test-client-secret",
    "UNITRACK_ENTRA_REQUIRE_MFA": "1",
    "UNITRACK_LOGIN_RETURN_URLS": f"{RETURN_URL},com.unitrack.student://auth/callback",
    "UNITRACK_SESSION_SECRET": "test-session-secret-that-is-long-enough-for-hs256",
}

_PRIVATE_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
_PRIVATE_PEM = _PRIVATE_KEY.private_bytes(
    serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
)
_JWK = {**json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(_PRIVATE_KEY.public_key())), "kid": "k1", "alg": "RS256"}


def _id_token(nonce: str, **overrides) -> str:
    now = datetime.now(timezone.utc)
    claims = {
        "iss": f"https://login.microsoftonline.com/{TENANT}/v2.0",
        "aud": CLIENT,
        "sub": "subject-1",
        "tid": TENANT,
        "oid": "oid-1",
        "preferred_username": "alice@stud.ubbcluj.ro",
        "nonce": nonce,
        "amr": ["pwd", "mfa"],
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(minutes=5)).timestamp()),
    }
    claims.update(overrides)
    return jwt.encode(claims, _PRIVATE_PEM, algorithm="RS256", headers={"kid": "k1"})


class EntraAuthTests(unittest.TestCase):
    def setUp(self):
        self.env = patch.dict(os.environ, ENV)
        self.env.start()
        self.addCleanup(self.env.stop)
        entra_auth._jwks_cache.clear()

        self.engine = create_engine(
            "sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool
        )
        self.SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=self.engine)
        Base.metadata.create_all(bind=self.engine)

        def override_get_db():
            db = self.SessionLocal()
            try:
                yield db
            finally:
                db.close()

        app.dependency_overrides[get_db] = override_get_db
        self.addCleanup(app.dependency_overrides.pop, get_db, None)
        self.client = TestClient(app, follow_redirects=False)

        db = self.SessionLocal()
        try:
            db.add_all(
                [
                    User(id="stu-1", name="Alice", role="student", group="933/1", optionals=[], entra_oid="oid-1"),
                    User(id="stu-2", name="Bob", role="student", group="933/1", optionals=[]),
                    User(id="tea-1", name="Ion", role="teacher", group="", optionals=[]),
                ]
            )
            db.commit()
        finally:
            db.close()

        jwks_patch = patch.object(entra_auth, "_get_json", return_value={"keys": [_JWK]})
        jwks_patch.start()
        self.addCleanup(jwks_patch.stop)
        self.token_mock = patch.object(entra_auth, "_post_form").start()
        self.addCleanup(patch.stopall)

    def _start_login(self, return_url: str = RETURN_URL):
        response = self.client.get("/api/auth/entra/login", params={"return": return_url})
        self.assertEqual(response.status_code, 302, response.text)
        query = parse_qs(urlparse(response.headers["location"]).query)
        return query["state"][0], query["nonce"][0], response

    def _callback(self, id_token: str, state: str | None = None):
        if state is None:
            state, _, _ = self._start_login()
        self.token_mock.return_value = {"id_token": id_token}
        return self.client.get("/api/auth/entra/callback", params={"code": "auth-code", "state": state})

    def _fragment(self, response) -> dict:
        self.assertEqual(response.status_code, 302, response.text)
        return parse_qs(urlparse(response.headers["location"]).fragment)

    def _db_user(self, user_id: str) -> User:
        db = self.SessionLocal()
        try:
            return db.get(User, user_id)
        finally:
            db.close()

    # --- login start -------------------------------------------------------

    def test_login_redirects_to_microsoft_with_pkce_s256(self):
        response = self.client.get("/api/auth/entra/login", params={"return": RETURN_URL})
        self.assertEqual(response.status_code, 302)
        location = urlparse(response.headers["location"])
        self.assertEqual(location.netloc, "login.microsoftonline.com")
        self.assertEqual(location.path, f"/{TENANT}/oauth2/v2.0/authorize")
        query = parse_qs(location.query)
        self.assertEqual(query["code_challenge_method"], ["S256"])
        self.assertEqual(query["client_id"], [CLIENT])
        self.assertIn("nonce", query)
        self.assertIn("code_challenge", query)

    def test_login_rejects_return_url_that_is_not_allowed(self):
        response = self.client.get("/api/auth/entra/login", params={"return": "https://evil.example/cb"})
        self.assertEqual(response.status_code, 400)

    def test_login_without_configuration_is_unavailable(self):
        with patch.dict(os.environ, {"UNITRACK_ENTRA_CLIENT_SECRET": ""}):
            response = self.client.get("/api/auth/entra/login", params={"return": RETURN_URL})
        self.assertEqual(response.status_code, 503)

    # --- callback ----------------------------------------------------------

    def test_linked_student_gets_a_session_in_the_fragment(self):
        state, nonce, _ = self._start_login()
        fragment = self._fragment(self._callback(_id_token(nonce), state))
        self.assertEqual(fragment["role"], ["student"])
        claims = session_tokens.verify_session(fragment["session"][0])
        self.assertEqual(claims["sub"], "stu-1")
        self.assertEqual(claims["ver"], 0)

    def test_teacher_domain_signs_in_as_teacher(self):
        state, nonce, _ = self._start_login()
        db = self.SessionLocal()
        try:
            db.get(User, "tea-1").entra_oid = "oid-teacher"
            db.commit()
        finally:
            db.close()
        token = _id_token(nonce, oid="oid-teacher", preferred_username="ion@ubbcluj.ro")
        fragment = self._fragment(self._callback(token, state))
        self.assertEqual(fragment["role"], ["teacher"])

    def test_unlinked_account_gets_a_link_step_instead_of_a_session(self):
        state, nonce, _ = self._start_login()
        fragment = self._fragment(self._callback(_id_token(nonce, oid="oid-new"), state))
        self.assertIn("link", fragment)
        self.assertNotIn("session", fragment)

    def test_link_step_ties_the_microsoft_account_to_the_user_once(self):
        state, nonce, _ = self._start_login()
        fragment = self._fragment(self._callback(_id_token(nonce, oid="oid-new"), state))
        link = fragment["link"][0]

        linked = self.client.post("/api/auth/entra/link", json={"link": link, "user_id": "stu-2"})
        self.assertEqual(linked.status_code, 200, linked.text)
        self.assertEqual(linked.json()["role"], "student")
        self.assertEqual(self._db_user("stu-2").entra_oid, "oid-new")
        self.assertEqual(
            session_tokens.verify_session(linked.json()["token"])["sub"], "stu-2"
        )

        again = self.client.post("/api/auth/entra/link", json={"link": link, "user_id": "stu-2"})
        self.assertEqual(again.status_code, 409)

    def test_link_rejects_a_row_that_already_has_a_microsoft_account(self):
        state, nonce, _ = self._start_login()
        link = self._fragment(self._callback(_id_token(nonce, oid="oid-new"), state))["link"][0]
        response = self.client.post("/api/auth/entra/link", json={"link": link, "user_id": "stu-1"})
        self.assertEqual(response.status_code, 409)
        self.assertEqual(self._db_user("stu-1").entra_oid, "oid-1")

    def test_link_rejects_a_user_with_the_other_role(self):
        state, nonce, _ = self._start_login()
        link = self._fragment(self._callback(_id_token(nonce, oid="oid-new"), state))["link"][0]
        response = self.client.post("/api/auth/entra/link", json={"link": link, "user_id": "tea-1"})
        self.assertEqual(response.status_code, 404)
        self.assertIsNone(self._db_user("tea-1").entra_oid)

    def test_link_rejects_an_expired_or_forged_link_token(self):
        response = self.client.post("/api/auth/entra/link", json={"link": "not-a-token", "user_id": "stu-2"})
        self.assertEqual(response.status_code, 401)

    def test_wrong_nonce_is_rejected(self):
        state, _, _ = self._start_login()
        fragment = self._fragment(self._callback(_id_token("some-other-nonce"), state))
        self.assertIn("error", fragment)
        self.assertNotIn("session", fragment)

    def test_wrong_tenant_is_rejected(self):
        state, nonce, _ = self._start_login()
        fragment = self._fragment(self._callback(_id_token(nonce, tid="other-tenant"), state))
        self.assertIn("error", fragment)

    def test_wrong_audience_is_rejected(self):
        state, nonce, _ = self._start_login()
        fragment = self._fragment(self._callback(_id_token(nonce, aud="someone-else"), state))
        self.assertIn("error", fragment)

    def test_expired_identity_is_rejected(self):
        state, nonce, _ = self._start_login()
        past = int((datetime.now(timezone.utc) - timedelta(hours=1)).timestamp())
        fragment = self._fragment(self._callback(_id_token(nonce, exp=past, iat=past - 60), state))
        self.assertIn("error", fragment)

    def test_missing_mfa_is_rejected(self):
        state, nonce, _ = self._start_login()
        fragment = self._fragment(self._callback(_id_token(nonce, amr=["pwd"]), state))
        self.assertIn("error", fragment)
        self.assertNotIn("session", fragment)

    def test_missing_mfa_is_accepted_when_the_check_is_switched_off(self):
        state, nonce, _ = self._start_login()
        with patch.dict(os.environ, {"UNITRACK_ENTRA_REQUIRE_MFA": "0"}):
            fragment = self._fragment(self._callback(_id_token(nonce, amr=["pwd"]), state))
        self.assertIn("session", fragment)

    def test_address_outside_the_ubb_domains_is_rejected(self):
        state, nonce, _ = self._start_login()
        fragment = self._fragment(
            self._callback(_id_token(nonce, preferred_username="alice@gmail.com"), state)
        )
        self.assertIn("error", fragment)

    def test_forged_state_gets_a_plain_error_and_no_redirect(self):
        forged = session_tokens.encode(
            {"sid": "x", "nonce": "n", "ret": RETURN_URL}, session_tokens.STATE_TYP, 600
        )
        with patch.dict(os.environ, {"UNITRACK_SESSION_SECRET": "someone-elses-secret-that-is-long-enough"}):
            response = self.client.get("/api/auth/entra/callback", params={"code": "c", "state": forged})
        self.assertEqual(response.status_code, 400)

    def test_return_url_not_on_the_allowlist_is_not_followed(self):
        state, nonce, _ = self._start_login()
        with patch.dict(os.environ, {"UNITRACK_LOGIN_RETURN_URLS": "https://only-this.example/cb"}):
            response = self.client.get("/api/auth/entra/callback", params={"code": "c", "state": state})
        self.assertEqual(response.status_code, 400)

    def test_user_cancelling_at_microsoft_returns_to_the_app_with_an_error(self):
        state, _, _ = self._start_login()
        response = self.client.get(
            "/api/auth/entra/callback", params={"error": "access_denied", "state": state}
        )
        fragment = self._fragment(response)
        self.assertIn("error", fragment)

    # --- sessions ----------------------------------------------------------

    def test_raw_user_id_is_no_longer_a_login(self):
        response = self.client.get("/api/student/schedule", headers={"Authorization": "Bearer stu-1"})
        self.assertEqual(response.status_code, 401)

    def test_session_token_authenticates_api_calls(self):
        response = self.client.get(
            "/api/student/schedule", headers={"Authorization": f"Bearer {session_tokens.issue_session('stu-1', 0)}"}
        )
        self.assertNotEqual(response.status_code, 401)

    def test_tampered_session_token_is_rejected(self):
        token = session_tokens.issue_session("stu-1", 0)
        # Changing the last signature characters breaks the HMAC without touching the payload.
        tampered = token[:-4] + ("AAAA" if not token.endswith("AAAA") else "BBBB")
        response = self.client.get("/api/student/schedule", headers={"Authorization": f"Bearer {tampered}"})
        self.assertEqual(response.status_code, 401)

    def test_expired_session_token_is_rejected(self):
        past = int((datetime.now(timezone.utc) - timedelta(days=2)).timestamp())
        token = session_tokens.encode({"sub": "stu-1", "ver": 0}, session_tokens.SESSION_TYP, 60, now=past)
        response = self.client.get("/api/student/schedule", headers={"Authorization": f"Bearer {token}"})
        self.assertEqual(response.status_code, 401)

    def test_state_or_link_token_cannot_be_used_as_a_session(self):
        link = entra_auth.make_link_token(entra_auth.EntraIdentity(oid="oid-x", email="a@stud.ubbcluj.ro", role="student"))
        response = self.client.get("/api/student/schedule", headers={"Authorization": f"Bearer {link}"})
        self.assertEqual(response.status_code, 401)

    def test_logout_ends_every_session_for_the_user(self):
        token = session_tokens.issue_session("stu-1", 0)
        headers = {"Authorization": f"Bearer {token}"}
        self.assertNotEqual(self.client.get("/api/student/schedule", headers=headers).status_code, 401)

        self.assertEqual(self.client.post("/api/auth/logout", headers=headers).status_code, 200)
        self.assertEqual(self._db_user("stu-1").token_version, 1)
        self.assertEqual(self.client.get("/api/student/schedule", headers=headers).status_code, 401)

    def test_websocket_accepts_a_session_and_rejects_a_raw_id(self):
        from auth_support import authed_ws

        with authed_ws(self.client, "/ws/user", "stu-1") as ws:
            ws.send_json({"type": "ping"})
            self.assertEqual(ws.receive_json(), {"type": "pong"})

        with self.client.websocket_connect("/ws/user") as ws:
            ws.send_json({"type": "auth", "token": "stu-1"})
            self.assertEqual(ws.receive_json()["type"], "error")


if __name__ == "__main__":
    unittest.main()
