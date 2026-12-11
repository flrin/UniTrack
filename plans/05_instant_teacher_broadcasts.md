# Feature 05 Plan: Instant Teacher Broadcasts & Shared WebSocket Hub

- **Branch Name:** `feat/v2-teacher-broadcasts` (from `v2` after merging `#04`)
- **Depends On:** `#01` Teams (linked info), `#02` Free Classrooms (`Classroom` room resolution), `#03` Notifications (`notificationService.ts` + ToastBanner)
- **Consumed By:** Plans 09, 10, 11, 14 (reuses `backend/ws_manager.py`, Vite `/ws` proxy, `frontend/src/hooks/useWebSocket.ts`), Plan 15 (consumes `SessionBroadcast` room/time mutations in `.ics`)
- **README Sections to Update:** Tech Stack (FastAPI WebSockets + `/ws` Vite proxy), Data Models (`SessionBroadcast`), API Contracts (REST `/api/teacher/broadcasts`, `/api/student/broadcasts`, WebSocket `/ws/user`, `/ws/session/{class_id}`)

---

## 1. Goal & Behavior Summary
Provide a **shared FastAPI WebSocket hub** and an **Instant Teacher Broadcast** tool enabling teachers to send urgent announcements to all students enrolled in a session (even if those students haven't checked in yet). Supports quick structured presets (**Room Change**, **Delayed Start**, **Cancelled**, **General Notice**) plus free-text messages, with an **opt-in toggle** on Room Change (`"Moved to DC504"`) and Delayed Start (`"+15 min"`) to mutate the session's active room/geofence/effective start time, immediately refreshing student schedules, geofence targets, and Free Classroom Finder occupancy (`#02`).

---

## 2. Shared WebSocket Infrastructure (Reused by `#09`, `#10`, `#11`, `#14`)

### 2.1 `backend/ws_manager.py`
Singleton `ConnectionManager` managing active WebSockets:
- **Subscriptions:**
  - `user_sockets: Dict[str, Set[WebSocket]]` — personal user channel (`/ws/user`), used for **Broadcasts**, **Lab Queue turn alerts**, **Office Hours updates**.
  - `session_sockets: Dict[str, Set[WebSocket]]` — per-session room (`/ws/session/{class_id}`), used for **Broadcasts**, **Lab Queue live order**, **Live Polls/Quizzes**, **Anonymous Q&A Wall**. Consolidated `Curs`: publish to the canonical ID's session room. `get_sibling_session_ids()` (00 §3.7) expands it to every subgroup socket, and the event's `class_id` is the canonical ID.
- **Authentication Helper `authenticate_websocket(websocket: WebSocket, db: Session) -> Optional[User]`:**
  1. Read `token = websocket.query_params.get("token")`.
  2. Call `await websocket.accept()`.
  3. If `not token`: wait up to `5.0s` for first JSON text message `{"type": "auth", "token": "<uuid>"}`.
  4. Look up `db.get(User, token)`; if missing or invalid, send `{"type": "error", "detail": "Unauthorized"}` and `await websocket.close(code=4001)`, return `None`.
  5. Keep-alive loop listening for client `{"type": "ping"}` -> reply `{"type": "pong"}`; unregister cleanly in `finally`.
- **Event envelope & names:** defined once in [00 §3.6](00_v2_roadmap_and_architecture.md). This plan emits `broadcast.created` and `broadcast.deleted` only, with the payloads listed there.

### 2.2 Vite Proxy & Frontend Hook
- **`frontend/vite.config.ts`:** Add proxy rule alongside `'/api'`:
  ```ts
  '/ws': { target: 'http://localhost:8000', ws: true, changeOrigin: true }
  ```
- **`frontend/src/services/wsClient.ts` & `frontend/src/hooks/useWebSocket.ts`:**
  - Builds URL relative to `VITE_API_BASE_URL` (replacing `http`->`ws`, `https`->`wss`) or `window.location.host`: `ws(s)://.../ws/session/${classId}?token=${encodeURIComponent(token)}` (plus sends fallback auth frame if needed).
  - Exponential backoff reconnect (`1s -> 2s -> 4s -> max 15s`) cleanly disabled in SSR (`typeof WebSocket === 'undefined'`).
  - Exposes `lastMessage`, `status ('connecting'|'open'|'closed')`, and `subscribe(eventType, callback)`.

---

## 3. Database Model (`backend/models.py`)

### `SessionBroadcast(Base)` (`__tablename__ = "session_broadcasts"`)
| Column | Type | Constraints / Default | Notes |
| --- | --- | --- | --- |
| `id` | `String` | `primary_key=True, default=lambda: str(uuid.uuid4())` | |
| `class_session_id` | `String` | `ForeignKey("class_sessions.id", ondelete="CASCADE"), nullable=False, index=True` | Canonical/selected session ID |
| `teacher_id` | `String` | `ForeignKey("users.id", ondelete="CASCADE"), nullable=False` | |
| `category` | `String` | `nullable=False, default="general"` | `"general" | "room_change" | "delayed_start" | "cancelled"` |
| `message` | `String` | `nullable=False` | Teacher message body |
| `apply_schedule_override` | `Boolean` | `default=False, nullable=False` | Opt-in toggle (B) vs notice-only (A) |
| `original_room` | `String` | `nullable=True` | Stored when room mutated for audit / `#02` occupancy delta |
| `new_room` | `String` | `nullable=True` | Target replacement room |
| `delay_minutes` | `Integer` | `nullable=True` | E.g. `15`, `30` when `category == "delayed_start"` |
| `is_cancelled` | `Boolean` | `default=False` | True when `category == "cancelled"` + `apply_schedule_override=True` |
| `created_at` | `DateTime(timezone=True)` | `nullable=False` | UTC timestamp |
| `is_deleted` | `Boolean` | `default=False, nullable=False` | Soft delete; see the DELETE rules in §4.2 |

---

## 4. Backend Logic & Endpoints (`backend/main.py` & `backend/schemas.py`)

### 4.1 Opt-in Schedule & Occupancy Side Effects
When `POST /api/teacher/broadcasts` receives `payload`:
1. Verify teacher assigned to `session` (`_is_teacher_assigned_to_class`). Resolve `get_sibling_session_ids()` (00 §3.7) so every subgroup receives the broadcast and the override.
2. Always insert `SessionBroadcast`.
3. **If `apply_schedule_override == True`:**
   - **If `category == "room_change"` and `payload.new_room`:**
     - Lookup `Classroom` (`#02`) by `new_room` (fallback to `get_building_coords(new_room)`).
     - Record `original_room = session.room`. Update `session.room`, `session.building_name`, `session.target_lat`, `session.target_lng` on the session (and sibling lecture sessions).
     - **Occupancy hook (`#02`):** `room_availability.py` applies active overrides to template slots with the rules in 02 §5.1 (a room change moves the busy interval; a cancellation removes it). This plan adds no other occupancy input.
   - **If `category == "delayed_start"` and `payload.delay_minutes > 0`:**
     - Store `delay_minutes` on `SessionBroadcast` and expose `effective_start_time = session.start_time + timedelta(minutes=delay_minutes)` + `is_delayed` / `delay_minutes` on `StudentScheduleItem` & `TeacherClassItem` (timing rules: §4.3).
   - **If `category == "cancelled"`:**
     - Set `is_cancelled = True` (freeing the room in `room_availability.py` and surfacing `"Cancelled"` tag in `ScheduleList` + `.ics` Plan 15).
4. **Push in Real Time:**
   - Find all enrolled students matching the session(s) (`_student_matches_session` / consolidated lecture match).
   - Broadcast `type="broadcast.created"` via `ws_manager` to both `session_sockets[class_id]` (all sibling IDs) AND `user_sockets[student_id]`.

### 4.2 Endpoints
- **`POST /api/teacher/broadcasts`** (`Depends(get_current_teacher)`):
  - Payload: `{ class_id, category, message, apply_schedule_override=False, new_room=None, delay_minutes=None }`.
  - Returns `BroadcastItem` (`201 Created`).
- **`GET /api/teacher/broadcasts/{class_id}`** (`Depends(get_current_teacher)`): lists broadcasts for that class (newest first).
- **`GET /api/student/broadcasts`** (`Depends(get_current_user_id)`):
  - Returns broadcasts from the last 7 days for sessions matching the student's schedule (includes `subject`, `class_time`, `teams` summary from `#01`).
- **`DELETE /api/teacher/broadcasts/{broadcast_id}`** (`Depends(get_current_teacher)`): soft-deletes the row (`is_deleted = True`) so the audit trail stays. Revert rules, per session and per field group (`room`, `delay`, `cancelled`):
  1. Overrides form an ordered history per group. The effective value is the newest non-deleted override in that group, or the original `ClassSession` value when none remains.
  2. Deleting an override that is **not** the newest non-deleted one in its group only marks it deleted. The effective value does not change.
  3. Deleting the newest one restores the previous non-deleted override in that group, or the original value.
  4. Emits `broadcast.deleted` (`reverted` = whether the effective value changed) to session and user sockets. `.ics` (15) and room occupancy (02) read effective values on every request, with no cached state, so they stay consistent.
- **WebSockets:**
  - `@app.websocket("/ws/user")`
  - `@app.websocket("/ws/session/{class_id}")`
- **Schedule Endpoint Updates:** Extend `StudentScheduleItem` & `TeacherClassItem` with optional `latest_broadcast: Optional[BroadcastItem] = None`, `is_cancelled: bool = False`, `delay_minutes: int = 0`.

---

### 4.3 Delayed-class timing contract (used by 03, 15, and `useAttendanceHeartbeat`)
- `start_time` and `end_time` are the original scheduled values. A delay never mutates them.
- `effective_start_time = start_time + d` and `effective_end_time = end_time + d`, where `d = delay_minutes`. The duration is kept, so calendar blocks don't shrink.
- GPS heartbeat window (`useAttendanceHeartbeat` and the `Present` logic): `[start_time, effective_end_time]`. On-time students check in from the original start as usual, and the heartbeat does not stop before the delayed end. Nothing starts earlier than `start_time`.
- `effective_*` drives display (countdowns, "Starts 14:15"), `.ics` `DTSTART` and `DTEND` (15), and room busy intervals (02 §5.1).
- A cancelled session (`is_cancelled`) keeps its time fields. The heartbeat endpoint stops accepting check-ins for it, room occupancy drops it, and `.ics` emits it as `STATUS:CANCELLED`.

## 5. Frontend Implementation

- **Services & Types:** `frontend/src/types/broadcast.ts`, `frontend/src/services/broadcastService.ts`.
- **WebSocket Integration (`DashboardPage.tsx`):**
  - Open `/ws/user` connection when `config` is active.
  - On `broadcast.created`: prepend to broadcasts state, trigger `sendBrowserNotification("⚠️ ${subject}", { body: message, tag: "broadcast-${id}" })`, show prominent top `ToastBanner`, and if `apply_schedule_override` is true, automatically re-fetch `getStudentSchedule()` so geofence coordinates, MapView pin, room badge, and `#03` Commute Alerts update immediately!
- **Teacher UI (`frontend/src/components/TeacherBroadcastPanel.tsx` + `.css`):**
  - Presets buttons: `Notice`, `Room Change`, `Delay Start`, `Cancel Class`.
  - When `Room Change` selected: room searchable dropdown populated from `GET /api/rooms/all` (`#02`) + checked/unchecked toggle `"Update class room, map geofence & Free Classroom Finder"` (opt-in defaults unchecked for free-text, or checked when using structured preset with clear explanatory label).
  - Quick suggestion to insert active course Teams link (`#01`) into note with one click.
- **Student UI:** Active broadcast alert banners right inside `ScheduleList` class cards + collapsible recent announcements strip above today's schedule.

---

## 6. Testing & Verification
- **Backend (`backend/test_broadcasts_api.py`):**
  1. Notice-only room text (`apply_schedule_override=False`) sends WS event without mutating `ClassSession.room`.
  2. Structured room change (`apply_schedule_override=True`, `new_room="DC504"`) mutates session room/coords AND updates `/api/rooms/free` (`DC508` becomes free, `DC504` becomes occupied!).
  3. Delete rules: deleting the newest room change restores the original room; deleting an older one leaves the current room unchanged; `delayed_start` keeps `start_time` and shifts `effective_end_time`.
  4. WebSocket test using Starlette/FastAPI `TestClient.websocket_connect("/ws/user?token=student-1")` receives broadcast JSON within milliseconds of `POST /api/teacher/broadcasts`, plus rejects bad tokens (`4001`) and verifies first-frame auth fallback.
- **Frontend (`frontend/tests/broadcasts.test.mjs`):** Mock WS handling, preset payload checks, SSR rendering of `TeacherBroadcastPanel` & cancelled/moved badges in `ScheduleList`.
- **Update `README.md` and merge `feat/v2-teacher-broadcasts` into `v2`.**
