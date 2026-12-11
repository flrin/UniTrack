# Feature 06 Plan: Peer Note & Resource Sharing + Shared Disk Upload Storage

- **Branch Name:** `feat/v2-peer-notes` (from `v2` after merging `#05`)
- **Depends On:** `#01` Teams (optional banner on subject resource view), `v2` base
- **Consumed By:** `#09` Lab Demo Queue (reuses `backend/storage.py` for optional ticket file/screenshot attachment), `#11` Anonymous Q&A Wall (reuses ClassSession detail drawer pattern)
- **README Sections to Update:** Data Models (`CourseResource`, `StoredFile`), API Contracts (`/api/resources`, `/api/files/upload`, `/api/files/{file_id}`), Env Vars (`UPLOAD_DIR`, `MAX_UPLOAD_MB`)

---

## 1. Goal & Behavior Summary
Provide a **per-class attachment board** linked to specific `ClassSession` dates and aggregated into a **searchable per-subject Resource Library**. Teachers can upload official slides, lab sheets, or study links; students can upload lecture notes or study guides or external links (Drive/GitHub). Resources display two distinct verification signals:
1. **`Attendance-Verified Author`** badge (automatically true if the student author had `status == "Present"` and `is_makeup_visit == False` on that session date).
2. **`Teacher-Verified`** badge (when the teacher clicks `"Approve / Verify"` or `"Pin"` on a student note).

Also builds **`backend/storage.py`**, the shared local-disk upload/download module reused by Feature `#09`.

---

## 2. Shared Local Disk Upload Module (`backend/storage.py`)

- **Env Config:**
  - `UPLOAD_DIR` (default: `Path(__file__).resolve().parent / "uploads"`). Ensure `.gitignore` includes `backend/uploads/`.
  - `MAX_UPLOAD_MB` (default: `15`).
- **Allowed Extensions & Content Types:**
  - Extensions: `{".pdf", ".pptx", ".ppt", ".docx", ".doc", ".txt", ".md", ".png", ".jpg", ".jpeg", ".webp", ".zip", ".c", ".cpp", ".h", ".py", ".java", ".js", ".ts"}`.
  - Sanitize original filename (`re.sub(r"[^A-Za-z0-9._-]", "_", name)[:100]`), verify extension against allowlist, generate `file_id = str(uuid.uuid4())`, write chunks checking total bytes `<= MAX_UPLOAD_MB * 1024 * 1024` (returning HTTP `413` if oversized, `415` if forbidden extension).
- **Stored Path:** `{UPLOAD_DIR}/{file_id}_{safe_name}` (stored inside `StoredFile` ORM row).
- **`StoredFile(Base)` (`__tablename__ = "stored_files"`):**
  - `id` (`String` PK), `uploader_id` (`ForeignKey("users.id", ondelete="CASCADE")`), `original_filename` (`String`), `stored_filename` (`String`), `content_type` (`String`), `size_bytes` (`Integer`), `created_at` (`DateTime(timezone=True)`).
- **Shared Endpoints (`backend/main.py`):**
  - `POST /api/files/upload` (`Depends(get_current_user_id)`, `UploadFile = File(...)`): returns `{ file_id, filename, content_type, size_bytes, download_url }`. *(Note: add `python-multipart` to `backend/requirements.txt` for FastAPI `UploadFile`/`Form` support!)*
  - `GET /api/files/{file_id}` (`Depends(get_current_user_id)`): streams file via `FileResponse` with safe `Content-Disposition` (`inline` for PDF/images, `attachment` for zip/code) after checking file exists on disk. Access = the uploader, or a user who can view a `CourseResource` or `LabQueueTicket` that references the file (`can_view_file(db, user, file)`). Accepts `Authorization: Bearer` or `?dl=<signed token>` (see above). A raw login UUID in a query string is never accepted.
  - `delete_stored_file(db, file_id)`: unlinks the disk file and deletes the `StoredFile` row **only if nothing still references it**: `CourseResource.stored_file_id` (this plan) and `LabQueueTicket.attachment_file_id` (09). `ondelete="SET NULL"` never removes files from disk, so this check is required. Called from `DELETE /api/resources/{id}` after the resource row is deleted.

---

### Signed download tokens (`backend/signed_urls.py`; Plan 14 reuses it)
- `make_download_token(file_id, user_id, ttl_seconds=300) -> str`: `base64url(json{file_id, user_id, exp}) + "." + HMAC-SHA256(UNITRACK_HMAC_SECRET, payload)`. `verify_download_token(token, file_id)` checks the signature, expiry, and that `file_id` matches.
- `POST /api/files/{file_id}/download-token` (Bearer, runs the same access check as GET) returns `{ "url": "/api/files/{file_id}?dl=<token>" }`. Header-less links (`<a href>`, `<img>`) use that URL.
- A token is a short-lived download grant, never a login credential, and it is not stored. Its `user_id` must still pass the access check when used.

## 3. Database Model (`backend/models.py`)

### `CourseResource(Base)` (`__tablename__ = "course_resources"`)
| Column | Type | Constraints / Default | Notes |
| --- | --- | --- | --- |
| `id` | `String` | `primary_key=True, default=lambda: str(uuid.uuid4())` | |
| `class_session_id` | `String` | `ForeignKey("class_sessions.id", ondelete="CASCADE"), nullable=False, index=True` | Specific dated session link |
| `subject` | `String` | `nullable=False, index=True` | Denormalized for fast subject-wide library queries |
| `author_id` | `String` | `ForeignKey("users.id", ondelete="CASCADE"), nullable=False` | Student or Teacher |
| `author_role` | `String` | `nullable=False` | `"teacher" | "student"` |
| `resource_type` | `String` | `nullable=False` | `"slides" | "lab_sheet" | "student_notes" | "study_guide" | "link"` |
| `title` | `String` | `nullable=False` | |
| `description` | `String` | `nullable=True` | |
| `stored_file_id` | `String` | `ForeignKey("stored_files.id", ondelete="SET NULL"), nullable=True` | Nullable when external URL |
| `external_url` | `String` | `nullable=True` | Validated `http(s)://` URL |
| `author_attended_session` | `Boolean` | `default=False, nullable=False` | Snapshot/live check: `Present` on this `class_session_id` (excluding `is_makeup_visit`) |
| `is_teacher_verified` | `Boolean` | `default=False, nullable=False` | Automatically `True` if posted by assigned teacher; toggled by teacher for student posts |
| `verified_by_teacher_id` | `String` | `ForeignKey("users.id", ondelete="SET NULL"), nullable=True` | |
| `is_pinned` | `Boolean` | `default=False, nullable=False` | |
| `created_at` | `DateTime(timezone=True)` | `nullable=False` | |

---

## 4. Backend Endpoints (`backend/main.py` & `backend/schemas.py`)

- **`GET /api/sessions/{class_id}/resources`** (`Depends(get_current_user_id)`):
  - Authorizes either the assigned teacher OR a student matching the session (for consolidated lectures, uses `get_sibling_session_ids()` (00 §3.7) so slides/notes posted to `Curs` are visible to all subgroups in that year!).
  - Returns `List[CourseResourceItem]` ordered by `is_pinned DESC, is_teacher_verified DESC, created_at DESC`.
- **`GET /api/subjects/{subject}/resources`** (`Depends(get_current_user_id)`):
  - Subject-wide chronological Resource Library! Filter params: `?resource_type=`, `?verified_only=bool`, `?search=text`.
  - Authorizes students who have `subject` in their schedule / optionals or teachers teaching `subject`.
  - Each item includes `session_date`, `session_time`, `class_type`, `author_name`, `author_role`, `author_attended_session`, `is_teacher_verified`, `file_download_url`, `file_name`, `file_size_bytes`, `external_url`.
- **`POST /api/sessions/{class_id}/resources`** (`Depends(get_current_user_id)`):
  - Payload: `{ title, description, resource_type, stored_file_id?, external_url? }` (must provide at least one of `stored_file_id` or `external_url`).
  - If `user.role == "teacher"`: validate `_is_teacher_assigned_to_class`, set `is_teacher_verified = True`.
  - If `user.role == "student"`: verify `_student_matches_session` (or consolidated lecture match). Compute `author_attended_session` by checking if an `AttendanceRecord` with `status == "Present"` exists for `(user.id, sibling_session_ids)` with `AttendanceRecord.is_makeup_visit.is_(False)`! (Note: students CAN share notes even if they want to contribute retroactively, with `author_attended_session = False` unless they attended!).
- **`PATCH /api/teacher/resources/{resource_id}/verify`** (`Depends(get_current_teacher)`):
  - Payload: `{ is_teacher_verified: bool, is_pinned?: bool }`. Validates teacher teaches `resource.subject`.
- **`DELETE /api/resources/{resource_id}`** (`Depends(get_current_user_id)`):
  - Allowed if `user.id == resource.author_id` OR assigned teacher of `resource.subject`. Deletes attached `StoredFile` too if orphaned.

---

## 5. Frontend Implementation

### 5.1 Dependency Update
- Remind implementor to add `python-multipart>=0.0.9` in `backend/requirements.txt` and `pip install` in `backend/venv`.

### 5.2 UI Components (`Clean Light Blue`)
- **`frontend/src/components/ClassDetailDrawer.tsx` + `.css`:**
  - Triggered by clicking `"Class Details & Materials"` on any class row in `ScheduleList` or `TeacherPage`. (Future **Plan 11 Anonymous Q&A** will also mount inside this drawer as a tab!)
  - Shows session metadata, `#01` Teams badge, and **Class Attachments & Notes** for that specific session date.
- **`frontend/src/components/ResourceLibraryPanel.tsx` + `.css`:**
  - Subject selector + search box + filter pills (`All`, `Official Slides & Labs`, `Teacher-Verified Notes`, `Peer Guides`).
  - Chronological timeline grouped by session date (`Nov 16 · Lecture · Slides & 2 Student Notes`).
  - **Verification Badges:**
    - `Official Material` (sky blue, uploaded by teacher)
    - `✓ Teacher-Verified` (emerald badge `#059669`)
    - `● Attended Session` (slate/sky badge when `author_attended_session === true`)
  - Upload form supporting drag/drop or file picker (calls `POST /api/files/upload` with progress feedback then `POST /api/sessions/{id}/resources`) OR pasting a URL.
  - Teacher action row on each peer upload: `"Verify"` / `"Unverify"` and `"Pin"` buttons + `"Delete"`.

---

## 6. Testing & Verification
- **Backend (`backend/test_resources_api.py`):**
  1. File upload validation: oversized (>15MB -> `413`), disallowed extension (`.exe` -> `415`), valid `.pdf`/`.png` upload + authenticated `/api/files/{id}` download + unauthenticated rejection (`401`). Uses `tempfile.TemporaryDirectory()` via `monkeypatch`/env `UPLOAD_DIR`.
  2. `author_attended_session` auto-sets to `True` when student had `"Present"` attendance on that session date and `False` otherwise.
  3. Teacher verification & pinning promotes notes and rejects unassigned teachers (`403`).
  4. Signed download token: valid for its file and user within 5 minutes; expired, tampered, or wrong-file tokens are rejected; a raw login UUID in `?dl=` is rejected.
  5. Deleting a resource keeps the disk file while another `CourseResource` or `LabQueueTicket` still references it.
  6. Chronological subject library aggregates across lectures + labs cleanly.
- **Frontend (`frontend/tests/peerNotes.test.mjs`):** Upload service tests, resource verification badges SSR tests, subject filter state tests.
- **Update `README.md` and merge `feat/v2-peer-notes` into `v2`.**
