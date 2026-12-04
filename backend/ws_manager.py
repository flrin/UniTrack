"""Shared WebSocket hub (feature 05). Reused by later real-time features.

Two channels: `user_sockets` for personal events, and `session_sockets` for events about one class
(keyed by canonical session id). Every socket is registered in exactly one place, and all dict
mutation happens on the event loop thread. Sync request handlers push through `publish_threadsafe`.
"""

import asyncio
import json
import logging
from datetime import datetime, timezone
from typing import Any, Dict, Iterable, Optional, Set

from fastapi import WebSocket

logger = logging.getLogger(__name__)

AUTH_FRAME_TIMEOUT_S = 5.0
UNAUTHORIZED_CODE = 4001
FORBIDDEN_CODE = 4003
PUBLISH_TIMEOUT_S = 5.0


def make_envelope(event_type: str, class_id: Optional[str], payload: Dict[str, Any]) -> Dict[str, Any]:
    """Roadmap §3.6 envelope: type, class_id (canonical or null), payload, timestamp."""
    return {
        "type": event_type,
        "class_id": class_id,
        "payload": payload,
        "timestamp": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
    }


class ConnectionManager:
    def __init__(self) -> None:
        self.user_sockets: Dict[str, Set[WebSocket]] = {}
        self.session_sockets: Dict[str, Set[WebSocket]] = {}
        self._loop: Optional[asyncio.AbstractEventLoop] = None

    def register_user(self, user_id: str, websocket: WebSocket) -> None:
        self._loop = asyncio.get_running_loop()
        self.user_sockets.setdefault(user_id, set()).add(websocket)

    def register_session(self, class_id: str, websocket: WebSocket) -> None:
        self._loop = asyncio.get_running_loop()
        self.session_sockets.setdefault(class_id, set()).add(websocket)

    def unregister(self, websocket: WebSocket) -> None:
        for registry in (self.user_sockets, self.session_sockets):
            for key in list(registry):
                registry[key].discard(websocket)
                if not registry[key]:
                    del registry[key]

    async def publish(
        self,
        envelope: Dict[str, Any],
        user_ids: Iterable[str] = (),
        class_ids: Iterable[str] = (),
    ) -> int:
        """Sends to every socket on the given channels, each socket once. Returns the send count."""
        targets: Set[WebSocket] = set()
        for user_id in user_ids:
            targets |= self.user_sockets.get(user_id, set())
        for class_id in class_ids:
            targets |= self.session_sockets.get(class_id, set())

        sent = 0
        for websocket in list(targets):
            try:
                await websocket.send_json(envelope)
                sent += 1
            except Exception:  # the client went away mid-send
                self.unregister(websocket)
        return sent

    def publish_threadsafe(
        self,
        envelope: Dict[str, Any],
        user_ids: Iterable[str] = (),
        class_ids: Iterable[str] = (),
    ) -> None:
        """Called from sync request handlers (worker threads). Never raises: the DB write has already committed."""
        loop = self._loop
        if loop is None or not loop.is_running() or not (self.user_sockets or self.session_sockets):
            return
        future = asyncio.run_coroutine_threadsafe(
            self.publish(envelope, list(user_ids), list(class_ids)),
            loop,
        )
        try:
            future.result(timeout=PUBLISH_TIMEOUT_S)
        except Exception:
            logger.warning("WebSocket publish failed for %s", envelope.get("type"), exc_info=True)


ws_manager = ConnectionManager()


async def read_auth_token(websocket: WebSocket, query_token: Optional[str]) -> Optional[str]:
    """Accepts the socket, then returns the token from the query string or the first auth frame.

    The first-frame fallback waits up to 5 seconds for {"type": "auth", "token": "<uuid>"}.
    """
    await websocket.accept()
    if query_token is not None:
        return query_token.strip() or None
    try:
        raw = await asyncio.wait_for(websocket.receive_text(), timeout=AUTH_FRAME_TIMEOUT_S)
        frame = json.loads(raw)
    except Exception:
        return None
    if isinstance(frame, dict) and frame.get("type") == "auth" and isinstance(frame.get("token"), str):
        return frame["token"].strip() or None
    return None


async def reject(websocket: WebSocket, code: int, detail: str = "Unauthorized") -> None:
    try:
        await websocket.send_json({"type": "error", "detail": detail})
    except Exception:
        pass
    try:
        await websocket.close(code=code)
    except Exception:
        pass  # the client already left, so there is nothing left to close


async def answer_control_frames(websocket: WebSocket) -> None:
    """Keep-alive loop: replies to {"type": "ping"}. Returns when the client disconnects."""
    from starlette.websockets import WebSocketDisconnect

    try:
        while True:
            raw = await websocket.receive_text()
            try:
                frame = json.loads(raw)
            except ValueError:
                continue
            if isinstance(frame, dict) and frame.get("type") == "ping":
                await websocket.send_json({"type": "pong"})
    except WebSocketDisconnect:
        return
