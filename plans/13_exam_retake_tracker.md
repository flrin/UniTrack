# Feature 13 Plan: Exam & Retake Session Tracker

- **Branch Name:** `feat/v2-exam-tracker` (from `v2` after merging `#12`)
- **Depends On:** `#02` Free Classrooms (`Classroom` room/building lookup)
- **Consumed By:** `#15` `.ics` Live Calendar Feed (exports student exams + pinned retakes and teacher-created exams)
- **README Sections to Update:** Data Models (`ExamSession`, `StudentPinnedRetake`), API Contracts (`/api/teacher/exams`, `/api/student/exams`, `/api/student/retakes/...`), AI Directives (explicitly note Exams NEVER trigger GPS heartbeat check-in)

---

## 1. Goal & Behavior Summary
Add an **Exam & Retake Period Mode** where teachers publish exam sessions (`"Exam" | "Retake" | "Colocviu"`) specifying target `year_code`/groups, date/time window, primary room (auto-resolving building/coords from `#02`'s `Classroom`), and structured/text **seat/series/group room splits** (e.g., `931-932: C310, 933: DC508`). Students see upcoming exams matching their subgroup/optionals PLUS can search & **pin Retake (*restanțe*) subjects** from prior years (`StudentPinnedRetake`) without modifying `User.group`, complete with live countdown timers. Strictly excluded from automated 60-second GPS check-in!

---

## 2. Database Models (`backend/models.py`)

### 2.1 `ExamSession(Base)` (`__tablename__ = "exam_sessions"`)
| Column | Type | Constraints / Default | Notes |
| --- | --- | --- | --- |
| `id` | `String` | `primary_key=True, default=lambda: str(uuid.uuid4())` | |
| `teacher_id` | `String` | `ForeignKey("users.id", ondelete="CASCADE"), nullable=False` | Creator / responsible professor |
| `subject` | `String` | `nullable=False, index=True` | |
| `exam_type` | `String` | `nullable=False` | `"Exam" | "Retake" | "Colocviu"` |
| `target_scope` | `String` | `nullable=False, index=True` | E.g. `"IE3"`, `"933"`, `"933/1"`, `"optional"`, or `"retake_pool"` |
| `start_time` | `DateTime(timezone=True)` | `nullable=False, index=True` | UTC timestamp |
| `end_time` | `DateTime(timezone=True)` | `nullable=False` | UTC timestamp (`end_time > start_time`) |
| `primary_room` | `String` | `nullable=True` | Resolved via `#02` `Classroom` |
| `building_name` | `String` | `nullable=True` | |
| `seat_splits` | `JSON` | `default=list` | Structured list e.g. `[{"label": "931-932 (A-M)", "room": "C310"}, {"label": "933", "room": "DC508"}]` |
| `seat_split_note` | `String` | `nullable=True` | Optional free-text fallback / additional instructions |
| `created_at` | `DateTime(timezone=True)` | `nullable=False` | |

### 2.2 `StudentPinnedRetake(Base)` (`__tablename__ = "student_pinned_retakes"`)
Unique constraint on `("student_id", "subject")`:
- `id` (`String` PK), `student_id` (`ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True`), `subject` (`String, nullable=False`), `pinned_at` (`DateTime(timezone=True), nullable=False`).

---

## 3. Backend Matching & Endpoints (`backend/main.py` & `backend/schemas.py`)

### 3.1 Student Exam Matching Logic
An `ExamSession` appears in `GET /api/student/exams` when **either**:
1. **Standard Match:** `exam.target_scope` matches student's `group` / `base_group` / `year_code` (via `_is_student_in_group`), OR (`exam.target_scope == "optional"` and `exam.subject` in `student.optionals`), OR
2. **Pinned Retake Match:** `exam.subject.lower()` is in the student's `StudentPinnedRetake` list (`exam.exam_type == "Retake"` OR `exam.target_scope == "retake_pool"` — or show all matching exam sessions for that pinned subject tagged `is_pinned_retake = True`).

### 3.2 Seat/Room Resolution Helper `resolve_student_seat_assignment(student: User, exam: ExamSession) -> Optional[str]`
Parses each `label` with this grammar: comma-separated tokens, where a token is a group (`933/1`), a base group (`933`), a year code (`IE3`), or an inclusive numeric range over base groups (`931-932`). Precedence: exact group > base group > range > year code. No match returns `None`, and the UI shows the full split table with "Check the table for your room". On a match, the student card highlights **"Your Room: DC508"** above the full split list.

### 3.3 Endpoints
- **`GET /api/teacher/exams`** (`Depends(get_current_teacher)`): returns exams created by this teacher or for subjects they teach, sorted by `start_time ASC`.
- **`POST /api/teacher/exams`** (`Depends(get_current_teacher)`):
  - Validates teacher teaches `subject` (**decided:** the caller must teach `subject` in the current schedule: `_is_teacher_assigned_to_class` on at least one `ClassSession` of that subject, otherwise `403`. Retakes for subjects a teacher no longer teaches are created by the subject's current teacher. v2 has no cross-teacher or admin path.)
  - Resolves `primary_room` against `Classroom` (`#02`) to populate `building_name`, checks `end_time > start_time`, stores `seat_splits`. An unknown `primary_room` or seat-split room returns `422`. Returns `ExamItem` (`201 Created`).
- **`PUT /api/teacher/exams/{exam_id}`** & **`DELETE /api/teacher/exams/{exam_id}`** (`Depends(get_current_teacher)`): validates `exam.teacher_id == teacher.id`.
- **`GET /api/student/exams`** (`Depends(get_current_user_id)`): returns `{ exams: List[StudentExamItem], pinned_retake_subjects: List[str] }`, where each item includes `exam_type`, `start_time`, `end_time`, `primary_room`, `building_name`, `seat_splits`, `resolved_room_for_me`, `is_pinned_retake`, and `seconds_until_start`.
- **`GET /api/exams/subjects`** (`Depends(get_current_user_id)`): returns distinct sorted subjects from `ClassSession` + `ExamSession` to power the student's Retake Search/Pin picker!
- **`POST /api/student/retakes/pin`** & **`DELETE /api/student/retakes/pin/{subject}`** (`Depends(get_current_user_id)`): pins/unpins a retake subject cleanly.

---

## 4. Frontend Implementation

### 4.1 Zero Heartbeat Guarantee
- Explicitly keep `ExamSession` objects **completely separate** from `schedule` passed into `useAttendanceHeartbeat(schedule)` in `DashboardPage.tsx`! Exams MUST NEVER trigger `navigator.geolocation` or `/api/student/checkin`.

### 4.2 UI Components (`Clean Light Blue`)
- **`frontend/src/components/StudentExamTracker.tsx` + `.css`:**
  - Mounted in `DashboardPage.tsx` under **`Academics`** tab (plus an optional compact "Next Exam in X days" pill banner when exam period is active within 14 days!).
  - Filter toggle (`All` / `Exams & Colocvii` / `Pinned Retakes`).
  - **`Manage Pinned Retakes` Drawer:** Searchable autocomplete over `/api/exams/subjects` to pin/unpin courses from prior years without touching Student Config.
  - **Exam Cards:** Badge for `Exam` (sky), `Retake` (amber `#D97706`), `Colocviu` (emerald), live **Countdown Timer** computed against `useNow()` (`3d 04h 12m`), highlighted **Assigned Room (`Your group 933 -> DC508`)** + expandable full seat/alphabetical splits table.
- **`frontend/src/components/TeacherExamManager.tsx` + `.css`:**
  - Mounted in `TeacherPage.tsx` under **`Planning & Calendar`** tab.
  - Form to create/edit exams: Subject, Exam Type (`Exam | Retake | Colocviu`), Target Scope (`IE3`, `933`, `retake_pool`), Date + Start/End time, Room selector from `GET /api/rooms/all` (`#02`), dynamic **Seat Split Builder** (`+ Add Split Row`: Label e.g. `931-932 A-L` + Room dropdown) + Notes.

---

## 5. Testing & Verification
- **Backend (`backend/test_exams_api.py`):**
  1. Teacher creates `Exam` with seat splits (`931-932 -> C310`, `933 -> DC508`); `John Doe` (`933/1`) receives `resolved_room_for_me == "DC508"`.
  2. Retake exam for prior-year `IE2` course hidden initially -> appears immediately after `POST /api/student/retakes/pin`, without modifying `User.group`.
  3. Room validation populates `building_name` from `#02`; invalid time window rejected (`422`); other teacher cannot delete someone else's exam (`403`).
- **Frontend (`frontend/tests/examTracker.test.mjs`):** Countdown formatting, heartbeat isolation check (exams don't call checkInService), SSR rendering of splits & retake pins.
- **Update `README.md` and merge `feat/v2-exam-tracker` into `v2`.**
