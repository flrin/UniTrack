# Feature 10 Plan: Live Polls & Pop Quizzes

- **Branch Name:** `feat/v2-live-polls` (from `v2` after merging `#09`)
- **Depends On:** `#05` WebSockets (`ws_manager.py`), `#07` Bonus Points & Activity Score View (`SubjectActivitySummary.quiz_total`), `#09` `verify_student_present_in_session()` helper
- **Consumed By:** Unified Student Activity & Continuous Score View (`#07`)
- **README Sections to Update:** Data Models (`LivePoll`, `LivePollOption`, `QuizResponse`), API Contracts (`/api/polls/...`, WebSocket `poll.opened`, `poll.tally`, `poll.closed`), Env Vars (none required)

---

## 1. Goal & Behavior Summary
Enable teachers to launch timed or manually closed **Live Polls** (ungraded, optional anonymous vs attributed responses, live histogram) or **Pop Quizzes** (auto-graded, single-choice or multi-choice with optional partial credit, per-response `QuizResponse` persistence + rolled up into Subject Continuous Score) across **any `class_type`** (`Curs`, `Laborator`, `Seminar`). Creation modal pre-selects **`"poll"`** as the smart default for `Curs` and **`"quiz"`** as the smart default for `Seminar`/`Laborator` while letting teachers switch freely. Strictly gated to **`status == "Present"`** students (`allow_makeup_visit=False`).

---

## 2. Database Models (`backend/models.py`)

### 2.1 `LivePoll(Base)` (`__tablename__ = "live_polls"`)
| Column | Type | Constraints / Default | Notes |
| --- | --- | --- | --- |
| `id` | `String` | `primary_key=True, default=lambda: str(uuid.uuid4())` | |
| `class_session_id` | `String` | `ForeignKey("class_sessions.id", ondelete="CASCADE"), nullable=False, index=True` | Canonical/selected session ID |
| `teacher_id` | `String` | `ForeignKey("users.id", ondelete="CASCADE"), nullable=False` | |
| `subject` | `String` | `nullable=False, index=True` | |
| `class_type` | `String` | `nullable=True` | `"Curs" | "Seminar" | "Laborator"` |
| `mode` | `String` | `nullable=False` | `"poll" | "quiz"` |
| `selection_mode` | `String` | `nullable=False, default="single_choice"` | `"single_choice" | "multi_choice"` |
| `question` | `String` | `nullable=False` | |
| `is_anonymous` | `Boolean` | `default=True, nullable=False` | Server-enforced: forced to `False` when `mode == "quiz"`. Clients cannot make a quiz anonymous |
| `partial_credit` | `Boolean` | `default=False, nullable=False` | Only applies when `mode == "quiz"` and `selection_mode == "multi_choice"` |
| `max_points` | `Float` | `default=1.0, nullable=False` | `0.0` when `mode == "poll"`, `> 0` when `mode == "quiz"` |
| `status` | `String` | `nullable=False, default="open"` | `"open" | "closed"` |
| `duration_seconds` | `Integer` | `nullable=True` | `None` = manual close only; else e.g. `60`, `120`, `300` |
| `opened_at` | `DateTime(timezone=True)` | `nullable=False` | |
| `expires_at` | `DateTime(timezone=True)` | `nullable=True` | Server-computed `opened_at + duration_seconds` |
| `closed_at` | `DateTime(timezone=True)` | `nullable=True` | |

### 2.2 `LivePollOption(Base)` (`__tablename__ = "live_poll_options"`)
- `id` (`String` PK), `poll_id` (`ForeignKey("live_polls.id", ondelete="CASCADE"), index=True`), `order_index` (`Integer`), `text` (`String`), `is_correct` (`Boolean, default=False`).
  - *Security Note:* Never include `is_correct` in student GET responses while `poll.status == "open"`! Reveal `is_correct` only to the teacher or to students *after* `poll.status == "closed"`.

### 2.3 `QuizResponse(Base)` (`__tablename__ = "quiz_responses"`)
Stores every submission (for quizzes stores grade metrics; for polls prevents duplicate votes & optionally records anonymous vs named attribution):
- `id` (`String` PK)
- `poll_id` (`ForeignKey("live_polls.id", ondelete="CASCADE"), nullable=False, index=True`)
- `user_id` (`ForeignKey("users.id", ondelete="CASCADE"), nullable=True, index=True`): **always set** when `mode == "quiz"` or `is_anonymous == False`; **`None`** only for anonymous polls. Anonymous polls still allow one vote per student, via `voter_hash`.
- `voter_hash` (`String, nullable=False`): `HMAC-SHA256(UNITRACK_HMAC_SECRET, f"poll:{poll_id}:{user_id}")`. It is keyed and domain-separated, so it cannot be precomputed from a list of student IDs. `UniqueConstraint("poll_id", "voter_hash")` guarantees one response per student per poll, even when anonymous.
- `class_session_id` (`ForeignKey("class_sessions.id", ondelete="CASCADE"), nullable=False, index=True`)
- `selected_option_ids` (`JSON, nullable=False` — `List[str]`)
- `is_correct` (`Boolean, nullable=True` — `None` for polls)
- `points_earned` (`Float, default=0.0, nullable=False`)
- `max_points` (`Float, default=0.0, nullable=False`)
- `submitted_at` (`DateTime(timezone=True), nullable=False`)

---

## 3. Server Validation, Scoring & Expiration Logic (`backend/polls.py` + `backend/main.py`)

1. **Auto-Close & Expiration Guard:**
   - Helper `sync_poll_expiration(db, poll: LivePoll)` checks if `poll.status == "open"` and `poll.expires_at` is set and `now > ensure_utc(poll.expires_at)`. If expired, marks `poll.status = "closed"`, `poll.closed_at = poll.expires_at` and commits.
   - `POST /api/polls/{poll_id}/respond` rejects late submissions after `expires_at` (plus a small 2s network grace if desired, or strict `now > expires_at`) with HTTP `409` (`"This poll/quiz has closed"`).
2. **Scoring Rules for `mode == "quiz"`:**
   - `single_choice`: exact match to the single `is_correct` option -> `points_earned = poll.max_points`, `is_correct = True`, else `0.0` / `False`.
   - `multi_choice` with `partial_credit == False` (all-or-nothing): `set(selected) == set(correct)` -> full points, else `0.0`.
   - `multi_choice` with `partial_credit == True`: `correct_picked = len(selected & correct)`, `wrong_picked = len(selected - correct)`, `score = max(0.0, (correct_picked - wrong_picked) / len(correct)) * poll.max_points`, rounded to 2 decimals; `is_correct = (set(selected) == set(correct))`.
3. **Histogram & Live Tallies:**
   - Compute per-option `{ option_id, text, count, percentage, is_correct (only when closed or teacher) }` + `total_responses`.
   - On submission: compute updated histogram and emit `poll.tally` over `ws_manager` (`#05`) to teacher / live viewers! (Only emit full option breakdown to teacher while open, or emit to everyone if `mode == "poll"`!).

---

## 4. REST Endpoints (`backend/main.py` & `backend/schemas.py`)

- **`POST /api/teacher/polls`** (`Depends(get_current_teacher)`):
  - Creates `LivePoll` + `LivePollOption`s. Validates assigned teacher, `len(options) >= 2`, for `mode == "quiz"` requires at least 1 `is_correct == True` (and strictly `1` if `single_choice`) and `max_points > 0`. For `mode == "quiz"` the server forces `is_anonymous = False` regardless of the payload, so `QuizResponse.user_id` is never `None` on a graded quiz. The response echoes the effective value.
  - Emits `poll.opened` over WebSocket to `/ws/session/{class_id}` (and sibling IDs for consolidated `Curs`) AND notifies checked-in students on `/ws/user` (`"New Pop Quiz: ..."` / `"New Poll"`).
- **`POST /api/teacher/polls/{poll_id}/extend`** (`Depends(get_current_teacher)`): `{ add_seconds: int }` -> extends `expires_at` (reopening if closed recently or while open) and broadcasts `poll.opened` / updated `expires_at`.
- **`POST /api/teacher/polls/{poll_id}/close`** (`Depends(get_current_teacher)`): closes manually immediately and broadcasts `poll.closed` (unlocking correct answers & student score cards!).
- **`GET /api/sessions/{class_id}/polls`** (`Depends(get_current_user_id)`):
  - Returns open + recent polls for the session (siblings via `get_sibling_session_ids()`, 00 §3.7), hiding `is_correct` and per-student answers for non-teachers while open, and attaching `my_response` for the caller.
- **`POST /api/polls/{poll_id}/respond`** (`Depends(get_current_student)`):
  - Enforces `verify_student_present_in_session(db, student, poll.class_session_id, allow_makeup_visit=False)`.
  - Validates poll open + not expired + not already submitted + valid option IDs (`len == 1` if `single_choice`).
  - Inserts `QuizResponse`, emits `poll.tally`. For `quiz` returns `{ submitted: true }` (hiding score until closed OR configurable immediate feedback -> safest: reveal score once `status == "closed"` to avoid answer sharing during timer!).
- **`GET /api/teacher/polls/{poll_id}/results`** (`Depends(get_current_teacher)`):
  - Returns histogram + individual student `QuizResponse` rows (`student_name`, `group`, `selected_option_ids`, `points_earned`, `submitted_at`) for graded quizzes or non-anonymous polls.
- **Integrate into `GET /api/student/activity-scores` (`#07`):**
  - Sum `QuizResponse.points_earned` per `(user_id, subject)` (matched via `QuizResponse.class_session_id -> ClassSession.subject`) into `SubjectActivitySummary.quiz_total`, add to `continuous_total`, and include itemized quiz entries inside a `quiz_entries` list!

---

## 5. Frontend Implementation

- **Types & Services:** `frontend/src/types/poll.ts`, `frontend/src/services/pollService.ts`.
- **Teacher UI (`frontend/src/components/TeacherPollPanel.tsx` + `.css`):**
  - Modal / Panel in `TeacherPage.tsx` (`Live Roster & Tools` tab):
    - **Smart Default:** When `selected.class_type === 'Curs'`, pre-selects `Mode: Poll (Ungraded)`, `Anonymous: Checked`; when `'Laborator'` or `'Seminar'`, pre-selects `Mode: Pop Quiz (Graded)`, `Points: 1.0`. Teacher can toggle either mode freely!
    - Question, Option rows (`+ Add option`, check correct boxes for Quiz), Selection Mode (`Single` / `Multi` + optional `Partial Credit`), Timer selector (`60s`, `2m`, `5m`, `Custom`, or `Manual close`).
    - **Live Histogram Visualization:** Clean Sky Blue SVG/CSS animated horizontal bar chart updating live via `useWebSocket` (`poll.tally`), countdown clock, `+30s Extend` button, `Close Now` button, and expandable `Student Quiz Scores` table.
- **Student UI (`frontend/src/components/StudentPollPanel.tsx` + `.css`):**
  - Inside `DashboardPage.tsx` (`In-Class Live` tab) + **floating auto-alert banner** whenever `poll.opened` arrives over WS while a class is active (+ browser notification)!
  - Checks `status === 'Present'` first (`"Check in to class to answer live polls/quizzes"`).
  - Live countdown bar (`expires_at - useNow()`), Radio/Checkbox choices, `Submit Answer`, waiting state (`"Submitted! Results will appear when the teacher closes the quiz"`), and post-close score + histogram + review card.
  - **`StudentActivityScores.tsx` (`#07`):** Shows `Quizzes` sub-total alongside `Bonus` and `Labs`!

---

## 6. Testing & Verification
- **Backend (`backend/test_polls_api.py`):**
  1. Unchecked-in (`Pending`/`Left Early`) student gets `403` on `/respond`.
  2. Polls & Quizzes work in both `Curs` and `Seminar`/`Laborator`.
  3. Server rejects submission after `expires_at` with `409`; `extend` re-enables; `close` unlocks `is_correct` and student points.
  4. Multi-choice partial credit vs all-or-nothing scoring accuracy; anonymous poll hides `user_id` while still blocking double vote.
  5. `GET /api/student/activity-scores` rolls `quiz_total` into `continuous_total`.
  6. WebSocket receives `poll.opened`, `poll.tally`, `poll.closed`.
- **Frontend (`frontend/tests/livePolls.test.mjs`):** Smart default mode by `class_type`, histogram rendering, countdown timer state, SSR checks.
- **Update `README.md` and merge `feat/v2-live-polls` into `v2`.**
