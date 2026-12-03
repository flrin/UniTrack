# Feature 09 Plan: Lab Demo & Grading Queue

- **Branch Name:** `feat/v2-lab-queue` (from `v2` after merging `#08`)
- **Depends On:** `#03` Notifications, `#05` WebSockets (`ws_manager.py`), `#06` File Storage (`storage.py`), `#08` Lab Matrix (`record_milestone_grade`)
- **Consumed By:** `#10` & `#11` (establishes shared `verify_student_present_in_session()` helper in `backend/main.py`)
- **README Sections to Update:** Data Models (`AttendanceRecord.is_makeup_visit`, `LabQueueTicket`), API Contracts (`/api/student/visiting-labs`, `/api/queue/...`), WebSocket Events (`queue.updated`, `queue.called`)

---

## 1. Goal & Behavior Summary
Replace hand-raising during labs with a real-time digital **Lab Demo & Grading Queue**. Requires the student to have **`status == "Present"`** for that lab session (supporting regular enrolled students AND **visiting students** from another group/subgroup of the same subject who come to demo past milestones via an isolated `is_makeup_visit=True` GPS check-in!). Students submit a **required text note** (specifying past milestone info when visiting) plus an **optional screenshot/archive attachment** via `#06`'s disk storage. Teachers click **"Next"**, **"Start Grading"**, **"Send to Back / Defer"** (no automatic queue skipping!), or **"Mark Done & Grade in Lab Matrix"** (`#08`). Live queue positions, current active student, and estimated wait time stream over WebSockets (`#05`) and notify the called student via Browser Notification (`#03`).

---

## 2. Database Changes (`backend/models.py`)

### 2.1 Extend `AttendanceRecord`
Add one column (preserving full backward compatibility via default `False`):
- `is_makeup_visit = Column(Boolean, default=False, nullable=False)`
- Update student schedule / elective completion / attendance stats queries to filter `AttendanceRecord.is_makeup_visit == False` so visiting another group's lab for a past milestone stays **strictly isolated** from home timetable and attendance threshold metrics.

### 2.2 New `LabQueueTicket(Base)` (`__tablename__ = "lab_queue_tickets"`)
| Column | Type | Constraints / Default | Notes |
| --- | --- | --- | --- |
| `id` | `String` | `primary_key=True, default=lambda: str(uuid.uuid4())` | |
| `class_session_id` | `String` | `ForeignKey("class_sessions.id", ondelete="CASCADE"), nullable=False, index=True` | Lab session being visited/attended |
| `student_id` | `String` | `ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True` | |
| `milestone_id` | `String` | `ForeignKey("lab_milestone_definitions.id", ondelete="SET NULL"), nullable=True` | Optional link to Lab 1..Lab 7 (`#08`) |
| `note` | `String` | `nullable=False` | Required text note (e.g. `"Lab 2 make-up - binary search"`) |
| `attachment_file_id` | `String` | `ForeignKey("stored_files.id", ondelete="SET NULL"), nullable=True` | Optional screenshot/code zip (`#06`) |
| `is_makeup_visit` | `Boolean` | `default=False, nullable=False` | True when student belongs to a different group |
| `status` | `String` | `nullable=False, default="waiting"` | `"waiting" | "grading" | "done" | "cancelled"` |
| `position_order` | `Integer` | `nullable=False` | Monotonic per session and **never renumbered**. New and deferred tickets take `MAX(position_order over all tickets of the session) + 1`, inside the transaction. `UniqueConstraint("class_session_id", "position_order")` makes a race fail loudly: retry once, then `409`. The displayed queue position is a computed rank among `waiting` tickets, not a stored value. |
| `deferred_count` | `Integer` | `default=0, nullable=False` | Tracks how many times sent to back |
| `joined_at` | `DateTime(timezone=True)` | `nullable=False` | |
| `called_at` | `DateTime(timezone=True)` | `nullable=True` | Set when teacher clicks `Next` / `Start Grading` |
| `completed_at` | `DateTime(timezone=True)` | `nullable=True` | Set when marked `done` (used to compute rolling avg grading duration) |

---

## 3. Attendance & Visiting Lab Check-In Mechanics (`backend/main.py`)

### 3.1 Shared `verify_student_present_in_session(db, student, class_session_id, allow_makeup_visit=False)`
Create in `backend/main.py` (reused verbatim by `#10` Polls & `#11` Q&A):
- Resolves the session through `get_sibling_session_ids()` (00 §3.7) and returns the record for any sibling. The caller must be `get_current_student` (00 §3.8).
- Accepts `status == "Present"`: `last_seen_at` within 120s (two missed 60s heartbeats), OR `override == True`.
- For Lab Queue (`#09`), accepts `is_makeup_visit=True` `"Present"` records too! (For `#10`/`#11` default `allow_makeup_visit=False` since polls/Q&A are home-session tools).

### 3.2 Visiting Lab Discovery & Check-In Endpoints
- **`GET /api/student/visiting-labs`** (`Depends(get_current_user_id)`):
  - Finds currently active sessions (`ensure_utc(start_time) - 15m <= now_utc < ensure_utc(end_time)`, compared in UTC; campus-local time is for display only) `ClassSession`s (`class_type` = `"Laborator"`) matching any **subject in the student's regular schedule/optionals**, where `required_group` does NOT match the student's home group (`not _is_student_in_group(...)`).
  - Returns session cards (`class_id`, `subject`, `group`, `time`, `room`, `building_name`, `target_lat`, `target_lng`) + whether student already checked in as a visitor.
- **`POST /api/student/visiting-checkin`** (`Depends(get_current_student)`, so teachers get `403`):
  - Payload: `CheckInPayload` (`{ class_id, user_lat, user_lng }`).
  - Verifies session is an active `Laborator` for one of the student's subjects. Calculates Haversine distance against room geofence (`<= session.radius_meters`).
  - If outside radius -> `403` with a structured `detail`: `{"detail": "You must be inside the visiting lab room to check in", "distance_meters": <int>, "radius_meters": <float>}` (00 §3.8). **No `AttendanceRecord` is written on rejection.** Unlike `/api/student/checkin`, which records `Left Early`, visiting check-in is all-or-nothing.
  - If inside radius -> upserts `AttendanceRecord` with `status = "Present"` and `is_makeup_visit = True` (never returned in `GET /api/student/schedule`!).
- **Home Schedule Exclusion:** A visiting check-in writes only an `AttendanceRecord`. It never creates a `ClassSession` or a room-occupancy row, so `room_availability` (02) ignores it. Verify `get_student_schedule()` excludes sessions/records with `is_makeup_visit == True` (and keeps `get_teacher_roster(class_id)` displaying visiting students clearly with an `"Advisor/Visitor"` badge if they checked in via visiting lab!).

---

## 4. Queue Wait-Time Math & Teacher State Transitions

### 4.1 Estimated Wait Time Helper `_estimate_wait_minutes(db, session: ClassSession, tickets_ahead: int)`
1. Look up recently completed `LabQueueTicket`s (`status == "done"`, `called_at` and `completed_at` present, duration between `30s` and `45m`) for this session (falling back to recent sessions by the same teacher/subject).
2. Compute average duration `avg_sec` (default **`300` seconds = 5 min** if `< 2` completed tickets exist).
3. If someone is currently `"grading"` (`elapsed = now - called_at`), remaining for current = `max(60, avg_sec - elapsed)`.
4. `estimated_wait_minutes = math.ceil((remaining_current + max(0, tickets_ahead - 1) * avg_sec) / 60)` (and `0` if currently grading this student, or `< 2 min` when position 1).

### 4.2 Endpoints (`backend/main.py`)
- **`GET /api/queue/{class_id}`** (`Depends(get_current_user_id)`):
  - Returns `{ class_id, current_grading: Optional[LabQueueTicketItem], waiting: List[LabQueueTicketItem], recent_done: List[LabQueueTicketItem], avg_minutes_per_student: float, my_ticket: Optional[LabQueueTicketItem] }`.
  - Includes each item's `queue_position` (1-based), `estimated_wait_minutes`, `note`, `is_makeup_visit`, `milestone_id`/`milestone_title`, `attachment_download_url`, and student `name`/`group`.
- **`POST /api/queue/{class_id}/join`** (`Depends(get_current_student)`):
  - Enforces `verify_student_present_in_session(db, student, class_id, allow_makeup_visit=True)`.
  - Prevents duplicate **active** (`waiting` or `grading`) ticket for the same student in the same session (`409` `"You are already in the queue"` — once marked `done` or cancelled, student CAN rejoin later in the same lab!).
  - Validates non-empty `note.strip()`. If `is_makeup_visit` record, ensure note isn't trivial (or remind in UI to include past milestone name).
  - Validates optional `attachment_file_id` exists in `StoredFile` and belongs to student, and optional `milestone_id`.
  - Assigns `position_order = (max_order or 0) + 1`, saves ticket, emits `queue.updated` to `/ws/session/{class_id}`.
- **`DELETE /api/queue/tickets/{ticket_id}`** (`Depends(get_current_user_id)`):
  - Allows student to leave their own `waiting` ticket (`status = "cancelled"`), emits `queue.updated`.
- **Teacher Actions (`Depends(get_current_teacher)` + `_is_teacher_assigned_to_class`):**
  - **`POST /api/teacher/queue/{class_id}/next`**:
    - Optional body `{ mark_current_done: bool = True, grade_payload?: { milestone_id, status, raw_score, penalty_waived?, manual_penalty?, feedback? } }`.
    - Marks active `"grading"` ticket `"done"` (`completed_at = now`), optionally calling `record_milestone_grade()` (`#08`) in the same transaction!
    - Picks earliest `"waiting"` ticket ordered by `position_order ASC`, sets `status = "grading"`, `called_at = now`.
    - Broadcasts `queue.updated` on `/ws/session/{class_id}` AND sends `queue.called` on `/ws/user` to the called student!
  - **`POST /api/teacher/queue/tickets/{ticket_id}/defer`** ("Send to Back"):
    - Explicit teacher-only action (**never automatic**). Moves ticket from `"grading"` or `"waiting"` back to `"waiting"` with `position_order = MAX(position_order over all tickets of the session) + 1` (same rule as join), increments `deferred_count += 1`, clears `called_at`, broadcasts `queue.updated` + notifies student (`"Sent to back of queue"`).
  - **`POST /api/teacher/queue/tickets/{ticket_id}/complete`** ("Mark Done / Grade"):
    - Marks `"grading"` (or `"waiting"`) ticket `"done"`, optionally records `#08` Lab Matrix grade, broadcasts `queue.updated`. (Allows finishing without immediately pulling the next student when taking a break or ending lab.)

---

## 5. Frontend Implementation

### 5.1 Student UI (`frontend/src/components/StudentLabQueuePanel.tsx` + `.css`)
- Placed in `DashboardPage.tsx` (`In-Class Live` tab), plus a **"Visit Another Lab (Past Milestone)"** expandable section calling `GET /api/student/visiting-labs` + 1-click GPS check-in button using `geolocationService` / `locationOverride`!
- **Eligibility Guard:** If not `"Present"` in the selected/visiting lab, displays clear status banner (`"GPS check-in required (status must be Present) to join the demo queue"`), disabling Join button cleanly.
- **Join Ticket Form:** Milestone dropdown (from `#08`, e.g. `Lab 2`, `Lab 3`), required Note textarea (auto-hints `"Include which past milestone you are demoing"` when `is_makeup_visit`), optional file/screenshot picker (`POST /api/files/upload` from `#06`).
- **Live Queue Tracker:** Subscribed via `useWebSocket('/ws/session/${classId}')`. Shows:
  - **"Now Being Graded"** banner card
  - User's big position badge (`#3 in queue · Est. wait: ~10 min`)
  - Web Notification (`"Your turn! Go to the teacher for your Lab Demo"`) fired on `queue.called`!

### 5.2 Teacher UI (`frontend/src/components/TeacherLabQueuePanel.tsx` + `.css`)
- Mounted in `TeacherPage.tsx` (`Live Roster & Tools` tab when `Laborator` or active session selected).
- Shows prominent **"Now Grading"** card with student Name, Group (plus `Visitor / Make-up` tag if `is_makeup_visit`), submitted Note, clickable Attachment preview/download, and inline **Quick Grade to Lab Matrix** form (`Milestone`, `Raw Score`, `Waive Late Penalty`, `Feedback`).
- Action buttons: **`Complete & Call Next`**, **`Finish (No Next)`**, **`Cannot Go Now -> Send to Back`**.
- Upcoming Queue list showing live waiting order, attachment badge, and deferred count.

---

## 6. Testing & Verification
- **Backend (`backend/test_lab_queue_api.py`):**
  1. `Pending` / `Left Early` student blocked with `403`; `"Present"` student (and manually overridden `"Present"` student) allowed to join.
  2. Visiting student outside geofence rejected (`403`); inside geofence creates `is_makeup_visit=True` `"Present"` record without polluting `GET /api/student/schedule`, and lets student join visiting queue.
  3. Empty note rejected (`422`); attachment via `#06` works.
  4. Teacher `Next` calls #1; Teacher `Send to Back` moves #1 after #2 and #3 (`deferred_count=1`), **never auto-skips on timer**; Teacher `Complete & Call Next` writes grade into `LabCheckpointGrade` (`#08`).
  5. Two concurrent joins get distinct `position_order` values. A cancelled ticket never causes a collision with a later join.
  6. WebSocket receives `queue.updated` and `queue.called` frames (payloads per 00 §3.6).
- **Frontend (`frontend/tests/labQueue.test.mjs`):** Visiting lab discovery, ticket join validation, WS queue state transitions, SSR render.
- **Update `README.md` and merge `feat/v2-lab-queue` into `v2`.**
