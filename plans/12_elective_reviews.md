# Feature 12 Plan: Elective Reviews & Peer Insights

- **Branch Name:** `feat/v2-elective-reviews` (from `v2` after merging `#11`)
- **Depends On:** `AttendanceRecord.is_makeup_visit` (`#09`), `StudentConfigForm` (`optionals` flow)
- **Consumed By:** Helps students pick electives in `StudentConfigForm.tsx`
- **README Sections to Update:** Data Models (`CompletedElective`, `ElectiveReview`), API Contracts (`/api/electives/reviews`, `/api/teacher/electives/verify`), Env Vars (`ELECTIVE_REVIEW_MIN_ATTENDANCE`)

---

## 1. Goal & Behavior Summary
Let verified students who completed an optional course submit anonymous, structured reviews (Workload, Project Heaviness, Grading/Quality, Exam Format tags, Would Recommend, Comment) to guide younger students selecting electives. Verification supports **three clean UUID-only paths** via `CompletedElective`:
1. **Seeded** via `POST /api/seed` (demo / historical completions) -> `"Teacher-Verified"`
2. **Marked by a teacher** (`POST /api/teacher/electives/verify`) -> `"Teacher-Verified"`
3. **Automatically earned** when a student has `>= K` (default `K = 3`, configurable via `ELECTIVE_REVIEW_MIN_ATTENDANCE`) regular (`is_makeup_visit == False`) `"Present"` `AttendanceRecord`s in that optional subject (stored in `User.optionals`) -> `"Attendance-Verified"`

Summaries, average ratings, and recent anonymized comments surface directly next to each course inside `StudentConfigForm.tsx`!

---

## 2. Database Models (`backend/models.py`)

### 2.1 `CompletedElective(Base)` (`__tablename__ = "completed_electives"`)
Unique constraint on `("user_id", "subject")`:

| Column | Type | Constraints / Default | Notes |
| --- | --- | --- | --- |
| `id` | `String` | `primary_key=True, default=lambda: str(uuid.uuid4())` | |
| `user_id` | `String` | `ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True` | |
| `subject` | `String` | `nullable=False, index=True` | Canonical elective course name |
| `verification_method` | `String` | `nullable=False` | `"attendance" | "teacher"` |
| `verified_by_teacher_id` | `String` | `ForeignKey("users.id", ondelete="SET NULL"), nullable=True` | Populated if teacher-verified |
| `academic_year_label` | `String` | `nullable=True` | E.g. `"2025-2026"` |
| `verified_at` | `DateTime(timezone=True)` | `nullable=False` | |

### 2.2 `ElectiveReview(Base)` (`__tablename__ = "elective_reviews"`)
Unique constraint on `("user_id", "subject")` (1 review per verified student per course, editable/updatable by author; author `name`/`id` NEVER exposed in public responses!):

| Column | Type | Constraints / Default | Notes |
| --- | --- | --- | --- |
| `id` | `String` | `primary_key=True, default=lambda: str(uuid.uuid4())` | |
| `user_id` | `String` | `ForeignKey("users.id", ondelete="CASCADE"), nullable=False` | Kept only for edit ownership & uniqueness; stripped from public responses |
| `subject` | `String` | `nullable=False, index=True` | |
| `verification_badge` | `String` | `nullable=False` | `"Attendance-Verified" | "Teacher-Verified"` |
| `reviewer_year_code` | `String` | `nullable=True` | Anonymous cohort context e.g. `"IE3"` |
| `workload_rating` | `Integer` | `nullable=False` | `1..5` (1 = light, 5 = heavy) |
| `project_heaviness` | `Integer` | `nullable=False` | `1..5` (1 = no/tiny project, 5 = major team/solo project) |
| `quality_rating` | `Integer` | `nullable=False` | `1..5` (overall course/grading quality) |
| `exam_format` | `String` | `nullable=False` | `"Written" | "Oral" | "Project" | "Continuous" | "Mixed"` |
| `would_recommend` | `Boolean` | `nullable=False` | True / False |
| `comment` | `String` | `nullable=True` | Optional text (`<= 800` chars) |
| `created_at` | `DateTime(timezone=True)` | `nullable=False` | |
| `updated_at` | `DateTime(timezone=True)` | `nullable=False` | |

---

## 3. Backend Eligibility & Endpoints (`backend/main.py` & `backend/schemas.py`)

### 3.1 Auto-Unlock Check Helper `resolve_elective_verification(db, student: User, subject: str) -> Optional[str]`
1. Check `CompletedElective` for `(student.id, func.lower(subject))`. If found: return `"Teacher-Verified"` if `verification_method == "teacher"` else `"Attendance-Verified"`.
2. Otherwise compute regular attendance count for `subject`:
   - Count distinct `AttendanceRecord.id` joined to `ClassSession` where `AttendanceRecord.user_id == student.id`, `AttendanceRecord.status == "Present"`, `AttendanceRecord.is_makeup_visit.is_(False)`, `func.lower(ClassSession.subject) == subject.lower()`, and `ClassSession.is_optional.is_(True)`, and `subject.lower()` must be in `[o.lower() for o in (student.optionals or [])]`. Both conditions are required.
   - Compare against `K = int(os.getenv("ELECTIVE_REVIEW_MIN_ATTENDANCE", "3"))`.
   - If `count >= K`: lazily upsert `CompletedElective(verification_method="attendance")` and return `"Attendance-Verified"`.
3. Otherwise return `None` (student is ineligible to submit a review, receives HTTP `403`).

### 3.2 Endpoints
- **`GET /api/electives/reviews`** **(public, no auth; decided)**: returns only anonymized aggregates and comment text, never `user_id`, names, or any identifier tied to a user. `StudentConfigForm` loads it before login, the same way `GET /api/student/optionals` is loaded, so the first render never returns `401`. Comments are capped at 800 characters, and the review form warns authors not to write names.
  - Query params: `?subject=...` (optional; if omitted returns summaries keyed/listed across all optional subjects).
  - Returns `List[ElectiveCourseInsights]`:
    `{ subject, review_count, avg_workload, avg_project_heaviness, avg_quality, recommend_percent, common_exam_formats: List[str], reviews: List[PublicElectiveReviewItem] }` (NO `user_id` or `name` anywhere!).
- **`GET /api/student/electives/eligible`** (`Depends(get_current_user_id)`):
  - Evaluates all optional subjects linked to student (`CompletedElective` + `User.optionals`) and returns `{ subject, eligible: bool, badge: str | null, present_count: int, required_count: int, my_review: ElectiveReviewItem | null }`.
- **`POST /api/student/electives/reviews`** (`Depends(get_current_student)`):
  - Payload: `{ subject, workload_rating (1..5), project_heaviness (1..5), quality_rating (1..5), exam_format, would_recommend, comment? }`.
  - Runs `resolve_elective_verification`. If `None`, rejects `403`. Upserts `ElectiveReview` (updating if student edits their review), returns `ElectiveReviewItem` (`200 OK`).
- **`POST /api/teacher/electives/verify`** (`Depends(get_current_teacher)`):
  - Payload: `{ student_id, subject, academic_year_label? }`. Validates teacher teaches `subject` (or has taught it), upserts `CompletedElective(verification_method="teacher", verified_by_teacher_id=teacher.id)`.
  - Also exposes `"Verify Completed Elective"` trigger cleanly on `TeacherPage` for roster/end-of-semester workflows!

---

## 4. Frontend Implementation

- **Types & Services:** `frontend/src/types/electiveReview.ts`, `frontend/src/services/electiveReviewService.ts`.
- **Integration 1: `StudentConfigForm.tsx`:**
  - When `availableOptionals` loads for a base group, fetch `GET /api/electives/reviews`.
  - Render compact inline insight strip next to each optional checkbox: e.g., `★ 4.4/5 · Workload 3.2/5 · Project 4.5/5 · Project-based · 88% recommend (12 reviews)` plus `"Read Reviews"` modal/expandable drawer showing anonymous reviews with `"Attendance-Verified"` (sky badge) or `"Teacher-Verified"` (emerald badge) tags!
- **Integration 2: `ElectiveReviewsPanel.tsx` + `.css` (inside `DashboardPage.tsx` `Academics` tab):**
  - Lists student's eligible courses (`"Write Review"` / `"Edit Review"`) and locked courses with progress pill (`"2/3 Present classes attended — attend 1 more or ask teacher to verify"`).
  - Review submission form with 1–5 pill selectors, Exam Format dropdown, Recommend toggle, comment box.
- **Integration 3: `TeacherPage.tsx`:** Optional button in `Course & Labs` when viewing an optional subject to mark a student `Teacher-Verified` completed.

---

## 5. Testing & Verification
- **Backend (`backend/test_elective_reviews_api.py`):**
  1. Unverified student (0–2 attendances) blocked with `403`.
  2. Reaching `K=3` regular `"Present"` attendances unlocks `"Attendance-Verified"`; visiting makeup labs (`is_makeup_visit=True`) do NOT count toward `K=3`!
  3. Teacher verification unlocks `"Teacher-Verified"` and updates/creates badge cleanly.
  4. Public `GET /api/electives/reviews` strips all PII (`user_id`, student `name`).
  5. Idempotent demo seed (`demo_v2=True`) populates realistic elective reviews for demo preview.
- **Frontend (`frontend/tests/electiveReviews.test.mjs`):** `StudentConfigForm` optional insight strip rendering, review form submission, verification badges SSR render.
- **Update `README.md` and merge `feat/v2-elective-reviews` into `v2`.**
