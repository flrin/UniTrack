# Feature 14 Plan: Office Hours (*Consultații*) Booking

- **Branch Name:** `feat/v2-office-hours` (from `v2` after merging `#13`)
- **Depends On:** `#01` Teams (online slot link inheritance), `#02` Classrooms (in-person room validation), `#03` Browser Notifications, `#05` WebSockets (`ws_manager.py`)
- **Consumed By:** `#15` `.ics` Live Calendar Feed (includes confirmed bookings on student & teacher subscription feeds)
- **README Sections to Update:** Data Models (`OfficeHourRule`, `OfficeHourBooking`), API Contracts (`/api/teacher/office-hours/...`, `/api/office-hours/...`, `/api/bookings/{id}/invite.ics`), WebSocket Events (`office_hours.updated`)

---

## 1. Goal & Behavior Summary
Let teachers publish weekly recurring office-hour blocks (*Consultații*, e.g., Thursdays `14:00–16:00` in room `DC508` or online via MS Teams), automatically sliced into **15-minute bookable appointments**. **Any authenticated student** across the faculty (supporting thesis supervision as well as coursework advising) can browse teachers, pick an open 15-minute slot, submit a required short agenda note (`"Thesis chapter 2 feedback"`), get instant conflict checking, download a single-event **`.ics` calendar invite**, and receive WebSocket / Browser Notification confirmations (and cancellation alerts).

---

## 2. Database Models (`backend/models.py`)

### 2.1 `OfficeHourRule(Base)` (`__tablename__ = "office_hour_rules"`)
Weekly recurring availability published by a teacher:

| Column | Type | Constraints / Default | Notes |
| --- | --- | --- | --- |
| `id` | `String` | `primary_key=True, default=lambda: str(uuid.uuid4())` | |
| `teacher_id` | `String` | `ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True` | |
| `day_of_week` | `Integer` | `nullable=False` | `0=Monday .. 6=Sunday` |
| `start_time_local` | `String` | `nullable=False` | `"HH:MM"` in `CAMPUS_TIMEZONE` e.g. `"14:00"` |
| `end_time_local` | `String` | `nullable=False` | `"HH:MM"` e.g. `"16:00"` (must yield `>= 15` min) |
| `slot_minutes` | `Integer` | `default=15, nullable=False` | Fixed at `15` in v2; a validator rejects other values. A fixed length makes exact-start uniqueness equivalent to overlap-freedom |
| `location_type` | `String` | `nullable=False` | `"in_person" | "online"` |
| `room` | `String` | `nullable=True` | E.g. `"DC508"` or office code (`in_person`) |
| `building_name` | `String` | `nullable=True` | Auto-resolved via `#02` when room recognized |
| `meeting_url` | `String` | `nullable=True` | MS Teams link or code (`online`, optionally prefilled from `#01`) |
| `notes` | `String` | `nullable=True` | E.g. `"Thesis advising & OS/OOP questions"` |
| `is_active` | `Boolean` | `default=True, nullable=False` | Soft-pause without destroying past bookings |
| `created_at` | `DateTime(timezone=True)` | `nullable=False` | |

### 2.2 `OfficeHourBooking(Base)` (`__tablename__ = "office_hour_bookings"`)
Concrete dated 15-minute reservation (`slot_start` stored cleanly in UTC):

| Column | Type | Constraints / Default | Notes |
| --- | --- | --- | --- |
| `id` | `String` | `primary_key=True, default=lambda: str(uuid.uuid4())` | |
| `rule_id` | `String` | `ForeignKey("office_hour_rules.id", ondelete="SET NULL"), nullable=True` | |
| `teacher_id` | `String` | `ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True` | |
| `student_id` | `String` | `ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True` | |
| `slot_start` | `DateTime(timezone=True)` | `nullable=False, index=True` | Exact UTC start |
| `slot_end` | `DateTime(timezone=True)` | `nullable=False` | `slot_start + slot_minutes` |
| `location_type` | `String` | `nullable=False` | Snapshot at booking time (`"in_person" | "online"`) |
| `location_detail` | `String` | `nullable=False` | Room + building OR Teams URL/code |
| `agenda_note` | `String` | `nullable=False` | Required `5..400` chars |
| `status` | `String` | `nullable=False, default="confirmed"` | `"confirmed" | "cancelled"` |
| `cancelled_by` | `String` | `nullable=True` | `"student" | "teacher"` |
| `cancellation_reason` | `String` | `nullable=True` | |
| `created_at` | `DateTime(timezone=True)` | `nullable=False` | |

**Double-booking guard (decided):** two partial unique indexes, which work on both SQLite and Postgres: `UNIQUE (teacher_id, slot_start) WHERE status = 'confirmed'` and `UNIQUE (student_id, slot_start) WHERE status = 'confirmed'`. Declare them in `__table_args__` in `models.py`. Insert inside one transaction. An `IntegrityError` maps to `409 Conflict` (`"Slot already booked"` for the teacher, `"You already have a consultation at this time"` for the student). The application-level pre-check only produces a friendlier message; the index is the real guarantee.

---

## 3. Slot Materialization & Per-Booking `.ics` Helper (`backend/office_hours.py`)

1. **`generate_upcoming_slots(rule: OfficeHourRule, existing_bookings: List[OfficeHourBooking], from_date: date, days: int = 14)`:**
   - Iterates local campus dates `[from_date .. from_date + days - 1]`.
   - When `d.weekday() == rule.day_of_week`, slices `[start_time_local .. end_time_local)` into `15`-minute intervals converted from `CAMPUS_TIMEZONE` to UTC with `zoneinfo`. DST-safe: a local time that does not exist on the spring-forward day is skipped, and an ambiguous fall-back time takes its first occurrence.
   - Skips past intervals (`slot_start <= now`).
   - Marks `is_booked = True` if a `confirmed` booking overlaps that interval.
2. **Per-Booking `.ics` Generator `build_booking_ics(booking, teacher, student) -> str`:**
   - Shared RFC 5545 VCALENDAR/VEVENT formatter (also cleanly extensible for `#15`!):
   - `METHOD:REQUEST`, `SUMMARY:Office Hours: {teacher.name} & {student.name}`, `DTSTART`/`DTEND` in UTC (`YYYYMMDDTHHMMSSZ`), `LOCATION` (`{room} ({building})` or Teams URL), `DESCRIPTION` (Agenda note + cancellation link/status), `STATUS:CONFIRMED` (or `CANCELLED` if cancelled).

---

## 4. Endpoints (`backend/main.py` & `backend/schemas.py`)

- **`GET /api/office-hours/teachers`** (`Depends(get_current_user_id)`):
  - Returns all teachers (`role == "teacher"`) who have active `OfficeHourRule`s, with their rules & notes (and Teams URL `#01` if online).
- **`GET /api/office-hours/teachers/{teacher_id}/slots`** (`Depends(get_current_user_id)`):
  - Query params: `?days=14` (`1..30`). Returns upcoming 15-min slots for that teacher with `is_booked`, `booked_by_me`, `location_type`, `location_detail`.
- **`POST /api/office-hours/bookings`** (`Depends(get_current_student)`):
  - Allows any `student` (`role == "student"`) to book an open slot: `{ rule_id, slot_start: datetime, agenda_note: str }`.
  - Verifies `slot_start` aligns with `rule` (`day_of_week`, `15`-min boundary, `slot_start > now`), no overlapping `confirmed` booking exists (`409`), creates `OfficeHourBooking`, emits `office_hours.updated` over `ws_manager` (`#05`) to BOTH `teacher_id` and `student_id`, and returns `OfficeHourBookingItem` (`201 Created`).
- **`GET /api/office-hours/my-bookings`** (`Depends(get_current_user_id)`):
  - Works for both students and teachers (`upcoming` + recent `cancelled`).
- **`POST /api/office-hours/bookings/{booking_id}/cancel`** (`Depends(get_current_user_id)`):
  - Allowed by the booking's `student_id` or `teacher_id`. Payload: `{ reason?: str }`. Updates `status = "cancelled"`, emits `office_hours.updated` via WS (`#05`) notifying the other party via Browser Notification (`#03`)!
- **`POST /api/office-hours/bookings/{booking_id}/invite-token`** (`Depends(get_current_user_id)`): same participant check as the `.ics` route; returns a 5-minute signed `?dl=` URL (Plan 06 helper).
- **`GET /api/office-hours/bookings/{booking_id}/invite.ics`** (`Depends(get_current_user_id)`, or a signed `?dl=` token from `POST /api/office-hours/bookings/{booking_id}/invite-token`, using the Plan 06 helper `backend/signed_urls.py`). Raw login UUIDs and `calendar_token` are not accepted here:
  - Validates caller is `booking.student_id` or `booking.teacher_id`. Returns `Response(content=ics_str, media_type="text/calendar", headers={"Content-Disposition": f'attachment; filename="consultatii-{booking_id}.ics"'})`.
- **Teacher Rule Management (`Depends(get_current_teacher)`):**
  - `GET /api/teacher/office-hours/rules`
  - `POST /api/teacher/office-hours/rules` (validates end > start + valid room from `#02` or Teams link)
  - `DELETE /api/teacher/office-hours/rules/{rule_id}` (deactivates `is_active=False` or deletes rule).

---

## 5. Frontend Implementation

- **Types & Services:** `frontend/src/types/officeHours.ts`, `frontend/src/services/officeHoursService.ts`.
- **Student UI (`frontend/src/components/OfficeHoursBookingPanel.tsx` + `.css`):**
  - Mounted in `DashboardPage.tsx` under **`Advising & Sync`** tab.
  - Left column: Teacher directory cards (filterable by name/subject, showing `In-Person · DC508` or `Online · MS Teams` badges).
  - Right column: Date pills -> crisp 15-minute slot chips (`14:00`, `14:15`, `14:30`... grayed out if booked, sky-blue on select). Selecting opens Agenda Note input + `"Confirm 15-min Appointment"` button.
  - **"My Upcoming Consultations"** list with location/Teams link, agenda summary, **`Download Invite (.ics)`** button, and **`Cancel`** button.
- **Teacher UI (`frontend/src/components/TeacherOfficeHoursPanel.tsx` + `.css`):**
  - Mounted in `TeacherPage.tsx` under **`Planning & Calendar`** tab.
  - Recurring Slot Publisher (Day of week, Start/End hours, `In-Person` room selector from `#02` vs `Online` auto-filled with `#01` Teams link/code + custom note).
  - Upcoming Booked Appointments list showing Student Name, Group, `15 min` window, Agenda Note, **`Download .ics`**, and **`Cancel with Reason`**.
- **WebSocket Reminders:** Subscribed on `/ws/user` (`office_hours.updated` triggers browser notification & updates slot grids live).

---

## 6. Testing & Verification
- **Backend (`backend/test_office_hours_api.py`):**
  1. Teacher creates recurring Thursday 14:00-15:00 rule -> generates 4 open 15-min slots per Thursday (`14:00, 14:15, 14:30, 14:45`).
  2. Any student (even not in teacher's classes — thesis advising case!) can book `14:15`; second student booking `14:15` gets `409 Conflict`.
  3. Empty/missing agenda note rejected (`422`); invalid unaligned `14:07` slot rejected (`422`).
  4. `GET /api/office-hours/bookings/{id}/invite.ics` returns valid `text/calendar` with `BEGIN:VCALENDAR`, `DTSTART`, `DTEND`, `SUMMARY`, `LOCATION`, and agenda text.
  5. Cancellation by teacher notifies student over WS and frees up the `14:15` slot again.
  6. Concurrent double-booking: two threads book the same slot; exactly one succeeds and the other gets `409`. This exercises the partial unique index, not only the pre-check.
- **Frontend (`frontend/tests/officeHours.test.mjs`):** Slot picker UI, conflict handling, agenda validation, `.ics` download URL, SSR tests.
- **Update `README.md` and merge `feat/v2-office-hours` into `v2`.**
