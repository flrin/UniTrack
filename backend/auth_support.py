"""Test helpers: session tokens minted with the real session-token code, for tests that call the API or WebSockets."""

from contextlib import contextmanager

import session_tokens

# New users start at token_version 0, so tokens minted here are valid for any fixture user.


def session_for(user_id: str) -> str:
    return session_tokens.issue_session(user_id, 0)


def bearer_value(user_id: str) -> str:
    """The Authorization header value for a valid session of `user_id`."""
    return f"Bearer {session_for(user_id)}"


@contextmanager
def authed_ws(client, path: str, user_id: str):
    """Opens a WebSocket and sends the session as the first frame, which is how the frontend authenticates."""
    with client.websocket_connect(path) as ws:
        ws.send_json({"type": "auth", "token": session_for(user_id)})
        yield ws
