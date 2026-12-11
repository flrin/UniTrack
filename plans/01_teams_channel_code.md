# Feature 01 Plan: MS Teams Code & Channel Integration

- **Branch Name:** `feat/v2-teams-channel` (from `v2`)
- **Depends On:** None (first feature on `v2`)
- **Consumed By:** Plan 05 (Broadcasts), Plan 06 (Peer Notes subject header), Plan 14 (Office Hours online link inheritance)
- **README Sections to Update:** Data Models (`TeamsChannel`), API Contracts (`/api/teacher/teams`, `/api/student/schedule` optional `teams_info`), UI Flows (`ScheduleList`, `TeacherPage`)

---

## 1. Goal & Behavior Summary
Allow teachers to insert a Microsoft Teams Join Code (e.g., `x7k9p2q`), optional Teams channel/team URL (`https://teams.microsoft.com/...`), and optional instructions for their course — configured once per `(teacher, subject)` with optional overrides per `class_type` (`Curs`, `Laborator`, `Seminar`) or `required_group` (`933/1`). Students see a clean Teams chip directly on each matching class card in `ScheduleList` with one-click **Copy Code** and **Open in Teams** actions.

---

## 2. Database Model (`backend/models.py`)

Add `TeamsChannel(Base)` (`__tablename__ = "teams_channels"`):

| Column | Type | Constraints / Default | Notes |
| --- | --- | --- | --- |
| `id` | `String` | `primary_key=True, default=lambda: str(uuid.uuid4())` | |
| `teacher_id` | `String` | `ForeignKey("users.id", ondelete="CASCADE"), nullable=False` | Teacher who configured it |
| `subject` | `String` | `nullable=False, index=True` | Exact subject name matching `ClassSession.subject` |
| `class_type` | `String` | `nullable=False, default=""` | `""` = any class type (course-wide default); or `"Curs"`, `"Laborator"`, `"Seminar"` |
| `required_group` | `String` | `nullable=False, default=""` | `""` = all groups for that teacher/subject; or `"933/1"`, `"IE3"`, etc. |
| `team_code` | `String` | `nullable=True` | e.g. `"x7k9p2q"` (at least one of `team_code` or `channel_url` required) |
| `channel_url` | `String` | `nullable=True` | Validated `https://` Teams/meeting URL |
| `note` | `String` | `nullable=True` | E.g. `"Use @stud.ubbcluj.ro account"` |
| `updated_at` | `DateTime(timezone=True)` | `nullable=False` | UTC timestamp |

**Uniqueness:** `class_type` and `required_group` are stored as `""` (never `NULL`), so SQLite's `NULL != NULL` rule cannot create duplicate rows. `models.py` enforces `__table_args__ = (UniqueConstraint("teacher_id", "subject", "class_type", "required_group", name="uq_teams_scope"),)`. The `PUT` upsert normalizes `None` to `""` before querying.

---

## 3. Pydantic Schemas (`backend/schemas.py`)

1. **`TeamsChannelSummary`** (shared nested object for student & teacher responses):
   ```python
   class TeamsChannelSummary(BaseModel):
       id: str
       subject: str
       class_type: Optional[str] = None
       required_group: Optional[str] = None
       team_code: Optional[str] = None
       channel_url: Optional[str] = None
       note: Optional[str] = None
   ```
2. **`TeacherTeamsUpsertPayload`**:
   - `subject: str` (non-empty)
   - `class_type: Optional[str] = None` (normalized: `""` or valid `"Curs"`/`"Laborator"`/`"Seminar"`)
   - `required_group: Optional[str] = None` (optional group/year filter)
   - `team_code: Optional[str] = Field(None, max_length=32)`
   - `channel_url: Optional[str] = Field(None, max_length=512)`
   - `note: Optional[str] = Field(None, max_length=280)`
   - Model validator: reject with 422 if both `team_code` and `channel_url` are empty/whitespace; validate `channel_url` starts with `https://` or `http://` when provided.
3. **Extend `StudentScheduleItem` and `TeacherClassItem`**:
   - Add optional field: `teams: Optional[TeamsChannelSummary] = None` (backward-compatible nullable field with default `None` so existing tests pass unchanged).

---

## 4. Backend Logic & Endpoints (`backend/main.py`)

### 4.1 Resolution Precedence Helper `_resolve_teams_for_session(db, session: ClassSession) -> Optional[TeamsChannel]`
1. Query all `TeamsChannel` rows where `func.lower(TeamsChannel.subject) == session.subject.strip().lower()`.
2. **Teacher-identity filter (required when `session.teacher_name` is set):** keep only rows whose owning `User` satisfies `_is_teacher_assigned_to_class(teacher, session)`. Without this, Teacher A's `Laborator` override shadows Teacher B's group of the same subject. If `session.teacher_name` is empty (UBB rows without a teacher column), fall back to all rows for the subject.
   - Specificity order (after step 2; `""` acts as a wildcard). **Most specific wins**:
     1. Exact `(subject, class_type == session.class_type, required_group == session.required_group)`
     2. Group override `(subject, class_type == "", required_group == session.required_group)`
     3. Class-type default `(subject, class_type == session.class_type, required_group == "")`
     4. Course-wide default `(subject, class_type == "", required_group == "")`
   - Tie-break (same specificity, two teachers): prefer the row whose teacher matches `session.teacher_name`. Never return two channels for one session.

### 4.2 REST Endpoints
- **`GET /api/teacher/teams`** (`Depends(get_current_teacher)`):
  - Optional query `?subject=...`. Returns `List[TeamsChannelSummary]` configured by this teacher, ordered by `subject`, specificity.
- **`PUT /api/teacher/teams`** (`Depends(get_current_teacher)`):
  - Verifies teacher teaches at least one `ClassSession` matching `payload.subject` (via `_is_teacher_assigned_to_class`), else `403`.
  - Upserts `TeamsChannel` for `(teacher.id, subject, norm_class_type, norm_required_group)`, where `None` normalizes to `""`. Returns `TeamsChannelSummary` (`200 OK`).
- **`DELETE /api/teacher/teams/{channel_id}`** (`Depends(get_current_teacher)`):
  - Verifies ownership `channel.teacher_id == teacher.id`, deletes, returns `{"message": "Teams channel removed"}`.
- **`GET /api/student/teams`** (`Depends(get_current_user_id)`):
  - Returns resolved `List[TeamsChannelSummary]` across all subjects in the student's configured schedule (useful for Plan 06 Peer Notes / Plan 14 Office Hours lookup too).
- **Wire into existing endpoints:**
  - `GET /api/student/schedule`: attach `teams=_resolve_teams_for_session(...)` to each `StudentScheduleItem`.
  - `GET /api/teacher/classes`: attach `teams=...` to each `TeacherClassItem`.

---

## 5. Frontend Implementation

### 5.1 Types & Services
- Update `frontend/src/types/student.ts` (`ScheduleItem`) and `frontend/src/types/teacher.ts` (`TeacherClass`) with `teams?: TeamsChannelSummary | null`.
- Add `TeamsChannelSummary` in new `frontend/src/types/teams.ts`.
- In `frontend/src/services/studentService.ts`: preserve `teams` object in `parseScheduleItem` (default `null`).
- In `frontend/src/services/teacherService.ts`: preserve `teams` in `getTeacherClasses`, plus add `getTeacherTeams()`, `upsertTeacherTeams(payload)`, `deleteTeacherTeams(channelId)`.

### 5.2 UI Components & Styling
1. **`frontend/src/components/TeamsChannelBadge.tsx` + `TeamsChannelBadge.css`:**
   - Renders inside `ScheduleList.tsx` (below `schedule-building`) and inside active class headers in `TeacherPage.tsx`.
   - Compact pill showing `MS Teams: <code>` with a one-click **"Copy Code"** button (writes to `navigator.clipboard.writeText`, shows transient `"Copied!"` feedback for 2s) and **"Open Channel"** `<a target="_blank" rel="noreferrer">` button when `channel_url` exists. Displays optional `note` tooltip/caption.
2. **`frontend/src/components/TeacherTeamsModal.tsx` (or collapsible panel card on `TeacherPage.tsx`):**
   - Pre-populates `subject`, plus a scope selector:
     - `All classes of {subject}` (course-wide default)
     - `Only {selected.class_type} ({selected.subject})`
     - `Only this group ({selected.group})`
   - Inputs: `Team Join Code`, `Teams URL (optional)`, `Instructions / Note`, Save & Remove buttons. Immediately refreshes teacher class list so the updated chip appears.
3. **Styling (`Clean Light Blue`):** Light sky pill (`background: #f0f9ff; border: 1px solid #bae6fd; color: #0369a1; border-radius: 8px`).

---

## 6. Testing & Verification
- **Backend (`backend/test_teams_api.py`):**
  1. Teacher creates course-wide Teams code -> appears on student's Lecture, Seminar, and Lab schedule items.
  2. Teacher adds subgroup override (`933/1`) -> `933/1` gets subgroup code while `933/2` still inherits course-wide default.
  3. Authorization: unassigned teacher or student calling `PUT /api/teacher/teams` gets `403`.
  4. Validation: empty code + empty URL rejected with `422`; invalid URL scheme rejected with `422`.
  5. Delete removes channel cleanly.
  6. Two teachers teach `Laborator` of the same subject in different groups: Teacher A's override is returned only for A's groups; Teacher B's group keeps its own channel (no shadowing).
  7. A session without `teacher_name` falls back to the subject-wide row.
- **Frontend (`frontend/tests/teamsChannel.test.mjs` + existing suites):**
  - Service tests for `upsertTeacherTeams`, `deleteTeacherTeams`, and `getStudentSchedule` preserving `teams`.
  - SSR render test confirming `ScheduleList` renders Teams code & URL when present and omits cleanly when `null`.
- **Checks:** `backend\venv\Scripts\python.exe -m unittest`, `npm --prefix frontend test -- --run`, `npm --prefix frontend run build`, update `README.md`, then merge `feat/v2-teams-channel` into `v2`.
