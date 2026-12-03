# Feature 07 Plan: In-Class Bonus Points & Activity Log

- **Branch Name:** `feat/v2-bonus-points` (from `v2` after merging `#06`)
- **Depends On:** `#05` (optional WebSocket notify) & `TeacherPage` roster (`issue16`)
- **Consumed By:** `#08` Lab Matrix (continuous activity summary integration), `#10` Live Polls & Pop Quizzes (rolls quiz `points_earned` into the unified Subject Activity & Score View created here)
- **README Sections to Update:** Data Models (`BonusPointEntry`), API Contracts (`/api/teacher/bonus-points`, `/api/student/activity-scores`), UI Flows (Teacher Roster quick-award buttons + Student Activity Gradebook)

---

## 1. Goal & Behavior Summary
Implement an **append-only ledger** (`BonusPointEntry`) allowing teachers to award activity/bonus points right from any student row on `StudentRoster` using one-tap presets (`+0.25`, `+0.5`, `+1.0`, `-0.25`) or an arbitrary float input (mandatory reason required when negative) with an optional note (`"Solved exercise 3 on board"`). Scores accumulate automatically across all 14 weeks of the semester by `(student_id, subject)` with sub-breakdowns by `class_type` (`Curs`, `Seminar`, `Laborator`), and surface transparently in a **Student Continuous Activity & Score View** (ready to absorb Pop Quiz points from `#10` and Lab Matrix totals from `#08`).

---

## 2. Database Model (`backend/models.py`)

### `BonusPointEntry(Base)` (`__tablename__ = "bonus_point_entries"`)
Append-only ledger (corrections add a `-0.25` row or soft-revoke via `voided` flag, preserving a clean audit trail!):

| Column | Type | Constraints / Default | Notes |
| --- | --- | --- | --- |
| `id` | `String` | `primary_key=True, default=lambda: str(uuid.uuid4())` | |
| `student_id` | `String` | `ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True` | |
| `teacher_id` | `String` | `ForeignKey("users.id", ondelete="CASCADE"), nullable=False` | Awarding instructor |
| `class_session_id` | `String` | `ForeignKey("class_sessions.id", ondelete="CASCADE"), nullable=False, index=True` | Specific dated session |
| `subject` | `String` | `nullable=False, index=True` | Canonical subject name |
| `class_type` | `String` | `nullable=False` | Normalized `"Curs" | "Seminar" | "Laborator" | "Other"` |
| `points` | `Float` | `nullable=False` | Non-zero float (e.g. `0.25`, `-0.25`, `1.5`) |
| `reason` | `String` | `nullable=True` | Required (non-empty) when `points < 0` |
| `source_type` | `String` | `nullable=False, default="manual"` | `"manual"` (allows future tags if needed) |
| `is_voided` | `Boolean` | `default=False, nullable=False` | Soft-void for clean audit trail on mistaken click |
| `created_at` | `DateTime(timezone=True)` | `nullable=False` | UTC timestamp |

---

## 3. Pydantic Schemas (`backend/schemas.py`)

1. **`BonusPointAwardPayload`:**
   - `class_id: str`
   - `student_id: str`
   - `points: float` (validate `points != 0` and `-100.0 <= points <= 100.0`)
   - `reason: Optional[str] = Field(None, max_length=240)`
   - Validator: if `points < 0`, require non-empty `reason.strip()`.
2. **`BonusPointLogItem`:**
   - `id`, `student_id`, `student_name`, `teacher_id`, `teacher_name`, `class_session_id`, `session_date` (datetime), `subject`, `class_type`, `points`, `reason`, `is_voided`, `created_at`.
3. **`RosterStudentItem` extension:**
   - Add `session_bonus_points: float = 0.0` (points awarded during *this* specific session) and `subject_activity_total: float = 0.0` (total active semester bonus points for `(student, subject)`).
4. **`SubjectActivitySummary` (for Student Gradebook & Teacher Export):**
   - `subject: str`
   - `bonus_total: float`
   - `breakdown_by_type: Dict[str, float]` (e.g., `{"Curs": 0.5, "Seminar": 1.25, "Laborator": 0.5}`)
   - `quiz_total: float = 0.0` *(placeholder `0.0` here; populated in Plan 10!)*
   - `lab_total: float = 0.0` *(placeholder `0.0` here; populated in Plan 08!)*
   - `continuous_total: float` (`bonus_total + quiz_total + lab_total`)
   - `entries: List[BonusPointLogItem]`

---

## 4. Backend Logic & Endpoints (`backend/main.py`)

### 4.0 Enrolled subjects (`get_enrolled_subjects(db, student) -> List[str]`)
The union of these sources, de-duplicated case-insensitively and keeping the original casing:
1. Subjects of every `ClassSession` where `_student_matches_session(student, session)` is true (mandatory classes, and optionals the student selected).
2. Every entry in `student.optionals`, even with no matching session row, so a chosen optional with no points still appears.
3. Subjects that already have a `BonusPointEntry`, `LabCheckpointGrade` (08) or `QuizResponse` (10) row for the student, so historical subjects never disappear.

Every subject in this set returns a summary, with zeros where there are no points.

### 4.1 Helper `compute_subject_bonus_rollup(db, student_id: str, subject: Optional[str] = None)`
Queries non-voided `BonusPointEntry` rows (`is_voided == False`), computes per-subject sums and per-`(subject, class_type)` sums rounded cleanly (`round(val, 4)`) to prevent IEEE-754 floating-point drift (e.g. `0.25 + 0.5 = 0.75`).

### 4.2 Endpoints
- **`POST /api/teacher/bonus-points`** (`Depends(get_current_teacher)`):
  - Validates student (`role == "student"`), class session (`_is_teacher_assigned_to_class`), non-zero points, mandatory reason if negative.
  - Note: Does NOT strictly block awarding to a student whose GPS temporarily glitched if the teacher manually sees them in class (or prefers roster visibility), though displays their current `status` in the roster!
  - Inserts `BonusPointEntry`, broadcasts lightweight `bonus.awarded` over `ws_manager` (`#05`) to `user_sockets[student_id]` (payload per 00 §3.6), returns `BonusPointLogItem` + updated `{ session_bonus_points, subject_activity_total }`.
- **`POST /api/teacher/bonus-points/{entry_id}/void`** (`Depends(get_current_teacher)`):
  - Validates awarding teacher (or assigned teacher of `entry.subject`) and sets `entry.is_voided = True`. Returns updated totals.
- **`GET /api/teacher/bonus-points`** (`Depends(get_current_teacher)`):
  - Query params: `?subject=...`, `?class_id=...`, `?class_type=...`, `?student_id=...`. Returns itemized `List[BonusPointLogItem]` + summary rollup table for CSV/inspection.
- **`GET /api/teacher/bonus-points/summary`** (`Depends(get_current_teacher)`):
  - Query params: `?subject=...`, optional `?group=...`, `?class_type=...`. Returns per-student `{ student_id, student_name, group, total_points, breakdown_by_type }` across the semester.
- **`GET /api/student/activity-scores`** (`Depends(get_current_student)`):
  - Returns `List[SubjectActivitySummary]` for every subject in `get_enrolled_subjects()` (§4.0), including subjects with `0.0` points, ordered alphabetically by subject.
- **Update `GET /api/teacher/roster/{class_id}`:**
  - Include `session_bonus_points` and `subject_activity_total` on each `RosterStudentItem`.

---

## 5. Frontend Implementation

### 5.1 Teacher Roster Integration (`StudentRoster.tsx` + `BonusPointPopover.tsx`)
- Add an **Activity** column to `StudentRoster.tsx` showing semester total + session delta (`1.25 pts (+0.25 today)`).
- Inline quick-tap pills on each roster row: `+0.25`, `+0.5`, `+1.0` (one tap calls `POST /api/teacher/bonus-points` immediately with optional default note, shows brief loading/success feedback) and `+ Custom / -` button opening a compact popover/drawer with numeric input, negative reason field, and recent audit entries (with `"Undo / Void"` action).
- Also add a `"Subject Activity Totals"` summary view/export-CSV button in `TeacherPage.tsx` (`Course & Labs` tab) filterable by `Curs` / `Seminar` / `Laborator`.

### 5.2 Student Dashboard Integration (`StudentActivityScores.tsx` + `.css`)
- Mounted in `DashboardPage.tsx` under the new **`Academics`** tab (`Subject Activity & Scores`).
- Clean Light Blue cards per subject showing:
  - Large sky-blue **Total Activity Score** (`1.75 pts`)
  - Breakdown pills (`Lecture: +0.5`, `Seminar: +1.0`, `Lab: +0.25`) *(ready for Lab Matrix & Quiz cards in `#08` and `#10`)*
  - Expandable itemized **Activity Log** (`Date · Class Type · +0.25 · Instructor · "Solved exercise 3 on board"`).
- Real-time toast + refresh when WebSocket `bonus.awarded` arrives (`+0.25 pts in Baze de date!`).

---

## 6. Testing & Verification
- **Backend (`backend/test_bonus_points_api.py`):**
  1. Negative points without `reason` rejected with `422`; negative points with `reason` succeeds cleanly.
  2. Multi-week rollup across `Curs` (week 1), `Seminar` (week 3), `Laborator` (week 5) returns exact overall subject total AND `breakdown_by_type`.
  3. Voiding an entry subtracts it from rollups while keeping `is_voided=True` in the audit ledger.
  4. `GET /api/teacher/roster/{class_id}` reflects `session_bonus_points` and `subject_activity_total`.
- **Frontend (`frontend/tests/bonusPoints.test.mjs`):** Roster quick-button triggers, custom negative validation, SSR rendering of `StudentActivityScores` ledger & breakdown.
- **Update `README.md` and merge `feat/v2-bonus-points` into `v2`.**
