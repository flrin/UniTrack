# Feature 11 Plan: Anonymous Q&A Wall

- **Branch Name:** `feat/v2-anonymous-qa` (from `v2` after merging `#10`)
- **Depends On:** `#05` WebSockets (`ws_manager.py`), `#06` ClassDetailDrawer, `#09` `verify_student_present_in_session()` helper
- **Consumed By:** Standalone live class tool + read-only subject Q&A archive
- **README Sections to Update:** Data Models (`QAQuestion`, `QAUpvote`), Env Vars (`UNITRACK_HMAC_SECRET`, 00 §3.9), API Contracts (`/api/sessions/{id}/qa/...`, `/api/subjects/{subject}/qa-archive`), WebSocket Events (`qa.created`, `qa.upvoted`, `qa.updated`)

---

## 1. Goal & Behavior Summary
Provide a **per-class live Q&A wall** where **`Present`** students submit doubts anonymously during a class and upvote each other's questions so instructors immediately see the most confusing topics sorted by upvotes without interrupting lecture flow. **Strictly anonymous to all**: `user_id` is NEVER stored on `QAQuestion` and NEVER exposed to teachers (preventing bonus-point attribution from Q&A). Uses a one-way salted HMAC digest to block duplicate upvotes while preserving anonymity, and exposes past session Q&As for the same subject in a read-only archive.

---

## 2. Database Models (`backend/models.py`)

### 2.1 `QAQuestion(Base)` (`__tablename__ = "qa_questions"`)
Notice: **NO `user_id` / `author_id` column!**

| Column | Type | Constraints / Default | Notes |
| --- | --- | --- | --- |
| `id` | `String` | `primary_key=True, default=lambda: str(uuid.uuid4())` | |
| `class_session_id` | `String` | `ForeignKey("class_sessions.id", ondelete="CASCADE"), nullable=False, index=True` | Canonical/selected `ClassSession` ID |
| `subject` | `String` | `nullable=False, index=True` | Denormalized for fast read-only subject archive queries |
| `body` | `String` | `nullable=False` | 5–500 chars validated |
| `upvote_count` | `Integer` | `default=1, nullable=False` | Initialized cleanly at `1` (or `0` + immediate creator upvote record) |
| `is_answered` | `Boolean` | `default=False, nullable=False` | Teacher marks question addressed |
| `teacher_reply` | `String` | `nullable=True` | Optional short written answer from teacher |
| `is_pinned` | `Boolean` | `default=False, nullable=False` | Teacher pins critical question |
| `is_hidden` | `Boolean` | `default=False, nullable=False` | Teacher moderation hide/soft-delete |
| `created_at` | `DateTime(timezone=True)` | `nullable=False` | |

### 2.2 `QAUpvoteDigest(Base)` (`__tablename__ = "qa_upvote_digests"`)
Prevents a student from upvoting the same question twice without linking any student ID in plaintext (`UniqueConstraint("question_id", "voter_digest")`):

| Column | Type | Constraints / Default | Notes |
| --- | --- | --- | --- |
| `id` | `String` | `primary_key=True, default=lambda: str(uuid.uuid4())` | |
| `question_id` | `String` | `ForeignKey("qa_questions.id", ondelete="CASCADE"), nullable=False, index=True` | |
| `voter_digest` | `String` | `nullable=False` | `HMAC-SHA256(UNITRACK_HMAC_SECRET, f"qa:{question_id}:{user_id}")`, hex-encoded |

*Secret:* uses the shared `UNITRACK_HMAC_SECRET` (00 §3.9) with the `qa:` prefix, so it cannot collide with poll digests (`poll:` prefix, Plan 10). Privacy trade-off, stated plainly: the server holds the secret and the database, so it can link a digest to a student ID, as it can for any login. Teachers and students never receive digests or author IDs. "Anonymous" here means "never shown", not "unlinkable by the server".

---

## 3. Privacy, Gating & Endpoints (`backend/main.py` & `backend/schemas.py`)

### 3.1 Session Scope Resolution
- Because lectures (`Curs`) may appear under sibling `ClassSession` rows, use `canonical_session_id()` (00 §3.7) so all subgroups attending the same lecture share ONE Q&A wall!
- For posting/upvoting (`POST`), enforce `verify_student_present_in_session(db, student, class_id, allow_makeup_visit=False)` -> rejects `Pending` / `Left Early` with `403`.
- Also verify the session is active (or within `±15 min` window, OR allow active + recently ended within 15 min so last-minute questions work; lock posting once ended > 15m -> read-only archive mode!).

### 3.2 Endpoints
- **`GET /api/sessions/{class_id}/qa`** (`Depends(get_current_user_id)`):
  - Authorizes enrolled students matching the session OR the assigned teacher.
  - Excludes `is_hidden == True` for students (teachers can optionally pass `?include_hidden=true` to review moderated items).
  - Computes `has_upvoted: bool` dynamically for the requesting student by checking `QAUpvoteDigest` matching their HMAC digest (without exposing digests!).
  - Sorted by `is_pinned DESC, is_answered ASC, upvote_count DESC, created_at DESC`.
- **`POST /api/sessions/{class_id}/qa`** (`Depends(get_current_student)`):
  - Verifies `"Present"` status (`403` if not present). Payload: `{ body: str }` (strip, validate `3 <= len <= 500`).
  - Inserts `QAQuestion(id=..., class_session_id=canonical_id, subject=..., body=..., upvote_count=1)` AND inserts `QAUpvoteDigest` for the author so author counts as initial upvote + cannot double-upvote. **Never touches `user_id` inside `QAQuestion`**.
  - Broadcasts `qa.created` over WebSocket (`/ws/session/{class_id}`) containing ONLY anonymous `QAQuestionItem` fields!
- **`POST /api/qa/{question_id}/upvote`** (`Depends(get_current_student)`):
  - Verifies `"Present"` status for that question's session.
  - Toggle or idempotent upvote: compute `voter_digest`. If digest exists, remove digest and decrement `upvote_count` (`unvote`), else insert digest and increment `upvote_count`. (Toggle UX feels great in live Q&A!). The digest insert or delete and the `upvote_count` update run in one transaction. A concurrent duplicate insert hits the `UniqueConstraint` and is treated as already voted, so nothing is double-counted.
  - Broadcasts `qa.upvoted` (`{ question_id, upvote_count }`) over WebSocket.
- **`PATCH /api/teacher/qa/{question_id}`** (`Depends(get_current_teacher)`):
  - Validates `_is_teacher_assigned_to_class`. Updates `is_answered`, `teacher_reply`, `is_pinned`, `is_hidden`. Never offers any bonus-point button! Emits `qa.updated` over WS.
- **`GET /api/subjects/{subject}/qa-archive`** (`Depends(get_current_user_id)`):
  - Read-only feed of past `ClassSession` Q&As under `subject` grouped by session date (only non-hidden questions), useful for exam revision!

---

## 4. Frontend Implementation

- **Types & Services:** `frontend/src/types/qa.ts`, `frontend/src/services/qaService.ts`.
- **Shared Component (`frontend/src/components/QAWallPanel.tsx` + `.css`):**
  - Accepts `{ classId, subject, role: 'student' | 'teacher', isStudentPresent?: boolean }`.
  - Mounted in Student **`In-Class Live`** tab AND `#06`'s `ClassDetailDrawer` (plus **Subject Q&A Archive** tab inside `ClassDetailDrawer` / `Academics`), and in Teacher **`Live Roster & Tools`** tab.
  - Subscribed to `useWebSocket('/ws/session/${classId}')` for instant new questions, upvote count reordering, and teacher answers.
  - Student composer explicitly displays privacy notice (`"100% Anonymous — your name is never saved or shown to peers or instructors"`). Disabled with clear banner if `status !== 'Present'`.
  - Upvote pill button (`▲ 14`) highlights sky-blue when `has_upvoted === true`.
  - Teacher view displays **`Mark Answered`**, **`Pin`**, **`Write Reply`**, and **`Hide / Remove`** controls — strictly zero student identity and zero bonus point links.

---

## 5. Testing & Verification
- **Backend (`backend/test_qa_api.py`):**
  1. Check `QAQuestion` model/DB row contains NO `user_id` and JSON response reveals zero author metadata.
  2. Non-`Present` student gets `403` on post and upvote; `"Present"` student succeeds.
  3. Same student upvoting twice toggles cleanly without inflating count > 1 per student; a second `"Present"` student increments to `2`.
  4. Teacher cannot trigger bonus points on Q&A; can reply, answer, pin, and hide (`is_hidden=True` hidden from student GET).
  5. Read-only archive returns past sessions for same subject.
  6. WebSocket receives `qa.created`, `qa.upvoted`, `qa.updated`.
- **Frontend (`frontend/tests/qaWall.test.mjs`):** Privacy disclaimer render, Present gate disabled UI, upvote toggle & teacher moderation controls SSR render.
- **Update `README.md` and merge `feat/v2-anonymous-qa` into `v2`.**
