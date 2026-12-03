# Feature 08 Plan: Lab Milestone & Checkpoint Matrix

- **Branch Name:** `feat/v2-lab-matrix` (from `v2` after merging `#07`)
- **Depends On:** `#07` Bonus Points & Subject Gradebook container (`SubjectActivitySummary.lab_total`)
- **Consumed By:** `#09` Lab Demo & Grading Queue (grading a ticket in `#09` writes straight into a milestone cell in this matrix)
- **README Sections to Update:** Data Models (`LabMilestoneDefinition`, `LabCheckpointGrade`), API Contracts (`/api/teacher/lab-matrix/...`, `/api/student/lab-progress`), UI Flows (`Course & Labs` tab on `TeacherPage` & `Academics` tab on `DashboardPage`)

---

## 1. Goal & Behavior Summary
Extend teacher tracking from simple single-session attendance into a spreadsheet-like **Lab Milestone & Checkpoint Matrix** tracking completion, late-week penalties, and per-assignment grades across the semester. Defaults to `Lab 1..Lab 7` per `(subject, group_or_year)` for instant setup, while allowing teachers to customize milestone count, titles, max points, due teaching week (`due_week`), and late-week penalty rules (`penalty_per_week`) with manual per-student penalty waivers. Integrates student lab scores cleanly into `#07`'s continuous Subject Activity view.

---

## 2. Database Models (`backend/models.py`)

### 2.1 `LabMilestoneDefinition(Base)` (`__tablename__ = "lab_milestone_definitions"`)
Defines the columns of a teacher's Lab Matrix for a course/group:

| Column | Type | Constraints / Default | Notes |
| --- | --- | --- | --- |
| `id` | `String` | `primary_key=True, default=lambda: str(uuid.uuid4())` | |
| `teacher_id` | `String` | `ForeignKey("users.id", ondelete="CASCADE"), nullable=False` | |
| `subject` | `String` | `nullable=False, index=True` | |
| `group_scope` | `String` | `nullable=False, index=True` | Specific group (`"933/1"`, `"933"`) or year code (`"IE3"`) |
| `order_index` | `Integer` | `nullable=False` | `1..N` (`1..7` by default) |
| `title` | `String` | `nullable=False` | E.g. `"Lab 1"`, `"Milestone 1 - Sorting"` |
| `max_points` | `Float` | `nullable=False, default=10.0` | |
| `due_week` | `Integer` | `nullable=True` | 1-based teaching week (e.g., `2`, `4`, `6`, `8`, `10`, `12`, `14`) |
| `penalty_per_week` | `Float` | `nullable=False, default=1.0` | Suggested deduction per late week |
| `max_penalty` | `Float` | `nullable=True` | Optional cap on late penalty |

### 2.2 `LabCheckpointGrade(Base)` (`__tablename__ = "lab_checkpoint_grades"`)
One cell `(milestone_id, student_id)` (`UniqueConstraint("milestone_id", "student_id")`):

| Column | Type | Constraints / Default | Notes |
| --- | --- | --- | --- |
| `id` | `String` | `primary_key=True, default=lambda: str(uuid.uuid4())` | |
| `milestone_id` | `String` | `ForeignKey("lab_milestone_definitions.id", ondelete="CASCADE"), nullable=False, index=True` | |
| `student_id` | `String` | `ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True` | |
| `graded_by_teacher_id` | `String` | `ForeignKey("users.id", ondelete="SET NULL"), nullable=True` | Supports grading when a student visits another group's lab assistant (`#09`) |
| `class_session_id` | `String` | `ForeignKey("class_sessions.id", ondelete="SET NULL"), nullable=True` | Optional link to the session where it was graded |
| `status` | `String` | `nullable=False, default="not_submitted"` | `"not_submitted" | "in_progress" | "completed" | "excused"` |
| `raw_score` | `Float` | `nullable=True` | Base score before penalty |
| `submitted_week` | `Integer` | `nullable=True` | Teaching week when graded/submitted (defaults to current `get_teaching_week_for_date()`) |
| `weeks_late` | `Integer` | `nullable=False, default=0` | `max(0, submitted_week - due_week)` when `due_week` set |
| `penalty_applied` | `Float` | `nullable=False, default=0.0` | Auto-computed or overridden |
| `penalty_waived` | `Boolean` | `default=False, nullable=False` | Teacher override to set effective penalty = `0` |
| `manual_penalty` | `Float` | `nullable=True` | Teacher-entered penalty. When set, auto-recalculation skips the row (already used by `PUT /grade`, now stored) |
| `penalty_source` | `String` | `nullable=False, default="auto"` | `"auto" | "manual" | "waived"`. Drives the recalculation rule in §4 |
| `final_score` | `Float` | `nullable=True` | `max(0.0, raw_score - (0.0 if penalty_waived else penalty_applied))` |
| `feedback` | `String` | `nullable=True` | Short comment from grading |
| `updated_at` | `DateTime(timezone=True)` | `nullable=False` | |

---

## 3. Shared Penalty Math & Auto-Provisioning Helper (`backend/lab_matrix.py`)

1. **`ensure_default_milestones(db, teacher: User, subject: str, group_scope: str) -> List[LabMilestoneDefinition]`:**
   - Checks if `LabMilestoneDefinition` exists for `(subject, group_scope)` (or fallback `(subject, year_code)`).
   - If empty, auto-creates **7 default milestones** (`Lab 1`..`Lab 7`, `max_points=10.0`, `due_week=idx * 2` capped at `SEMESTER_WEEKS`, `penalty_per_week=1.0`).
2. **`calculate_final_grade(milestone, raw_score, submitted_week, penalty_waived, manual_penalty=None)`:**
   - Computes `weeks_late = max(0, submitted_week - milestone.due_week)` if both exist else `0`.
   - Computes `suggested = weeks_late * milestone.penalty_per_week` (clamped by `milestone.max_penalty` if set).
   - `penalty = 0.0 if penalty_waived else (manual_penalty if manual_penalty is not None else suggested)`.
   - `final_score = round(max(0.0, raw_score - penalty), 2)` if `raw_score is not None` else `None`.
3. **Reusable `record_milestone_grade(db, ...)` function:** Exported cleanly so Feature `#09` (Lab Demo Queue) calls it directly when grading a student ticket!

---

## 4. Backend Endpoints (`backend/main.py` & `backend/schemas.py`)

- **`GET /api/teacher/lab-matrix`** (`Depends(get_current_teacher)`):
  - Query params: `?subject=...&group=...` (optional `&auto_init=true`). Validates teacher teaches `(subject, group)`.
  - Returns `{ subject, group_scope, current_teaching_week, milestones: List[LabMilestoneSchema], rows: List[{ student_id, student_name, group, total_score, max_possible_score, grades_by_milestone: Dict[milestone_id, LabCheckpointGradeItem] }] }`.
- **`PUT /api/teacher/lab-matrix/milestones`** (`Depends(get_current_teacher)`):
  - Bulk upsert / reorder / add / remove `LabMilestoneDefinition` items (`title`, `max_points`, `due_week`, `penalty_per_week`, `max_penalty`) for `(subject, group_scope)`. **Recalculation rule (decided):** when `due_week`, `penalty_per_week`, or `max_penalty` changes, the server recalculates, in the same transaction, every `LabCheckpointGrade` of that milestone with `penalty_source == "auto"`. Rows with `"manual"` keep their `manual_penalty`. Rows with `"waived"` keep `penalty_applied = 0`. Only `weeks_late`, `penalty_applied` and `final_score` change; `raw_score` and `submitted_week` never do. The response reports `{recalculated, skipped_manual, skipped_waived}`.
- **`PUT /api/teacher/lab-matrix/grade`** (`Depends(get_current_teacher)`):
  - Payload: `{ milestone_id, student_id, class_session_id?, status, raw_score?, submitted_week?, penalty_waived=False, manual_penalty?, feedback? }`.
  - Validates teacher teaches `milestone.subject` (allowing any lab instructor of that subject to grade past milestones when a student visits another subgroup!).
  - Computes the late-week penalty automatically unless waived or manually overridden. Sets `penalty_source` to `waived`, `manual`, or `auto` accordingly. Upserts `LabCheckpointGrade`, and returns `LabCheckpointGradeItem` + updated row `total_score`.
- **`GET /api/student/lab-progress`** (`Depends(get_current_user_id)`):
  - Returns student's lab milestones & grades grouped by `subject` (matched across their group/base_group/year_code milestones), including breakdown per `Lab 1..N`, late penalties applied/waived, feedback, and total score.
- **Integrate into `GET /api/student/activity-scores` (`#07`):**
  - Populate `lab_total` and add to `continuous_total` alongside `bonus_total`.

---

## 5. Frontend Implementation

- **Types & Services:** `frontend/src/types/labMatrix.ts`, `frontend/src/services/labMatrixService.ts`.
- **Teacher UI (`frontend/src/components/LabMatrixGrid.tsx` + `.css`):**
  - Mounted in `TeacherPage.tsx` under **`Course & Labs`** tab, with subject/group picker.
  - **Sticky-Column Spreadsheet Table:** Left column frozen on student Name/Group (`Clean Light Blue` hover rows), columns for `Lab 1`..`Lab N` showing completion status badge + score (`8/10 (-2 late)`) and Total column.
  - Clicking any cell opens an inline **Grade Cell Drawer/Modal**: status selector (`Completed`, `In Progress`, `Excused`, `Not Submitted`), `Raw Score`, `Submitted Week` (auto-filled to current week with quick preview `"2 weeks late -> -2 pts"`), `"Waive late penalty"` checkbox, manual penalty override, feedback note, Save.
  - `"Configure Milestones"` modal: add/remove labs, rename (`Lab 1` -> `Project Phase 1`), edit due weeks & penalty per week.
- **Student UI (`frontend/src/components/StudentLabProgress.tsx` + `.css`):**
  - Mounted under **`Academics`** tab alongside Bonus Points (`#07`), displaying milestone progress bars (`5/7 completed`), per-lab grade chips, late-week penalties or `"Waived"`, and instructor feedback.

---

## 6. Testing & Verification
- **Backend (`backend/test_lab_matrix_api.py`):**
  1. Auto-initializes `Lab 1..Lab 7` on first fetch.
  2. Customizes milestones (add `Lab 8`, change `penalty_per_week=2.0`) and verifies persistence.
  3. On-time grading (`submitted_week <= due_week`) -> `weeks_late=0`, `penalty_applied=0`, full `final_score`.
  4. Late grading (`submitted_week=6`, `due_week=4`, `penalty_per_week=1.5`) -> `weeks_late=2`, `penalty_applied=3.0`; setting `penalty_waived=True` restores full score.
  5. Cross-subgroup lab instructor of the same subject can grade a visiting student's past milestone.
  6. `GET /api/student/activity-scores` reflects `lab_total` cleanly.
- **Frontend (`frontend/tests/labMatrix.test.mjs`):** Matrix service mapping, late-penalty preview helper tests, SSR render of grid cells and StudentLabProgress cards.
- **Update `README.md` and merge `feat/v2-lab-matrix` into `v2`.**
