import uuid
from datetime import datetime, timezone

from sqlalchemy import Boolean, Column, DateTime, Float, ForeignKey, Index, Integer, JSON, String, UniqueConstraint, text
from database import Base


class User(Base):
    __tablename__ = "users"

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    name = Column(String, nullable=False)
    role = Column(String, nullable=False, default="student")
    group = Column(String, nullable=True)  # e.g., "933/1"
    optionals = Column(JSON, default=list)  # list of chosen elective subject names
    calendar_token = Column(String, nullable=True, unique=True, index=True)  # secret .ics feed token, never the login UUID
    entra_oid = Column(String, nullable=True, unique=True, index=True)  # Microsoft Entra object id, set on first link
    token_version = Column(Integer, nullable=False, default=0, server_default=text("0"))  # bumped on logout


class ClassSession(Base):
    __tablename__ = "class_sessions"

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    subject = Column(String, nullable=False)
    start_time = Column(DateTime(timezone=True), nullable=False)
    end_time = Column(DateTime(timezone=True), nullable=False)
    building_name = Column(String, nullable=False)
    target_lat = Column(Float, nullable=False)
    target_lng = Column(Float, nullable=False)
    radius_meters = Column(Float, default=100.0)
    required_group = Column(String, nullable=False)  # "933", "933/1", "IE3", etc.
    is_optional = Column(Boolean, default=False)
    room = Column(String, nullable=True)
    teacher_name = Column(String, nullable=True)
    frequency = Column(String, nullable=True)  # "sapt. 1", "sapt. 2", ""
    class_type = Column(String, nullable=True)  # "Curs", "Laborator", "Seminar"


class AttendanceRecord(Base):
    __tablename__ = "attendance_records"

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    user_id = Column(String, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    class_session_id = Column(String, ForeignKey("class_sessions.id", ondelete="CASCADE"), nullable=False)
    status = Column(String, default="Pending")  # "Pending", "Present", "Left Early"
    check_in_time = Column(DateTime(timezone=True), nullable=True)
    last_seen_at = Column(DateTime(timezone=True), nullable=True)
    override = Column(Boolean, default=False)
    # True for a visiting-lab check-in (feature 09). Home schedule and attendance metrics ignore these rows.
    is_makeup_visit = Column(Boolean, default=False, nullable=False)


class LabQueueTicket(Base):
    """One student's place in a lab demo queue. `class_session_id` is the canonical session id.

    `position_order` never changes once assigned except on defer, and is unique per session, so a race on
    join fails loudly instead of creating two tickets with the same place.
    """

    __tablename__ = "lab_queue_tickets"
    __table_args__ = (UniqueConstraint("class_session_id", "position_order", name="uq_lab_queue_position"),)

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    class_session_id = Column(
        String,
        ForeignKey("class_sessions.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    student_id = Column(String, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    milestone_id = Column(
        String,
        ForeignKey("lab_milestone_definitions.id", ondelete="SET NULL"),
        nullable=True,
    )
    note = Column(String, nullable=False)
    attachment_file_id = Column(String, ForeignKey("stored_files.id", ondelete="SET NULL"), nullable=True)
    is_makeup_visit = Column(Boolean, default=False, nullable=False)
    status = Column(String, nullable=False, default="waiting")  # waiting | grading | done | cancelled
    position_order = Column(Integer, nullable=False)
    deferred_count = Column(Integer, nullable=False, default=0)
    joined_at = Column(DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc))
    called_at = Column(DateTime(timezone=True), nullable=True)
    completed_at = Column(DateTime(timezone=True), nullable=True)


class TeamsChannel(Base):
    """Microsoft Teams join code / channel link configured by a teacher for one subject.

    `class_type` and `required_group` use "" (never NULL) for "any", so the unique
    constraint behaves on SQLite, where NULL != NULL.
    """

    __tablename__ = "teams_channels"
    __table_args__ = (
        UniqueConstraint("teacher_id", "subject", "class_type", "required_group", name="uq_teams_scope"),
    )

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    teacher_id = Column(String, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    subject = Column(String, nullable=False, index=True)
    class_type = Column(String, nullable=False, default="")  # "" | "Curs" | "Laborator" | "Seminar"
    required_group = Column(String, nullable=False, default="")  # "" | "933/1" | "IE3" ...
    team_code = Column(String, nullable=True)
    channel_url = Column(String, nullable=True)
    note = Column(String, nullable=True)
    updated_at = Column(
        DateTime(timezone=True),
        nullable=False,
        default=lambda: datetime.now(timezone.utc),
        onupdate=lambda: datetime.now(timezone.utc),
    )


class Classroom(Base):
    """A physical teaching room from UBB's legenda page."""

    __tablename__ = "classrooms"

    room_code = Column(String, primary_key=True)  # "DC508", "C310", "2/I"
    building_name = Column(String, nullable=False)  # raw location text from the legenda
    building_group = Column(String, nullable=False, index=True)  # filter pill, see utils.BUILDING_GROUPS
    target_lat = Column(Float, nullable=False)
    target_lng = Column(Float, nullable=False)
    is_excluded = Column(Boolean, nullable=False, default=False)  # virtual, catedra, online, ...


class RoomOccupancySlot(Base):
    """One weekly template slot of a room, scraped from `sali/{room}.html`."""

    __tablename__ = "room_occupancy_slots"

    id = Column(String, primary_key=True)  # deterministic UUIDv5 (see scraper.sync_classrooms_and_occupancy)
    room_code = Column(String, ForeignKey("classrooms.room_code", ondelete="CASCADE"), nullable=False, index=True)
    academic_year = Column(Integer, nullable=False)  # start year, e.g. 2026 for 2026-2027
    semester = Column(Integer, nullable=False)  # 1 or 2
    day_of_week = Column(Integer, nullable=False, index=True)  # 0 = Monday .. 6 = Sunday
    start_minute = Column(Integer, nullable=False)  # minutes since local midnight
    end_minute = Column(Integer, nullable=False)
    frequency = Column(String, nullable=False, default="")  # "", "sapt. 1", "sapt. 2"
    subject = Column(String, nullable=True)
    formatia = Column(String, nullable=True)


class TravelTimeCache(Base):
    """Google Distance Matrix result for one ordered pair of campus buildings.

    Only Google results are stored; the heuristic is cheap and is recomputed each time.
    Building keys are campus coordinates rounded to 4 decimals (about 11 m).
    """

    __tablename__ = "travel_time_cache"

    id = Column(String, primary_key=True)  # f"{origin_key}->{dest_key}"
    origin_name = Column(String, nullable=False)
    dest_name = Column(String, nullable=False)
    distance_meters = Column(Float, nullable=False)
    walking_minutes = Column(Integer, nullable=False)
    bus_minutes = Column(Integer, nullable=False)
    source = Column(String, nullable=False, default="google_distance_matrix")
    updated_at = Column(
        DateTime(timezone=True),
        nullable=False,
        default=lambda: datetime.now(timezone.utc),
    )


class FacultyAnnouncement(Base):
    """One faculty announcement scraped from cs.ubbcluj.ro (article, sidebar notice or RSS item)."""

    __tablename__ = "faculty_announcements"

    id = Column(String, primary_key=True)  # sha256 of the canonical URL; see news_scraper.news_item_id
    title = Column(String, nullable=False)
    summary = Column(String, nullable=True)
    url = Column(String, nullable=False)
    language = Column(String, nullable=False, index=True)  # "ro" | "en"
    source_section = Column(String, nullable=False)  # "main_ro" | "students_ro" | "news_en" | "sidebar" | "rss"
    category = Column(String, nullable=False, index=True)
    published_at = Column(DateTime(timezone=True), nullable=True, index=True)
    scraped_at = Column(DateTime(timezone=True), nullable=False)


class UserAnnouncementRead(Base):
    """Read state per user and announcement."""

    __tablename__ = "user_announcement_reads"
    __table_args__ = (UniqueConstraint("user_id", "announcement_id", name="uq_user_announcement_read"),)

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    user_id = Column(String, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    announcement_id = Column(
        String,
        ForeignKey("faculty_announcements.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    read_at = Column(DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc))


class StoredFile(Base):
    """An uploaded file on local disk. Only `storage.py` reads or writes the disk path."""

    __tablename__ = "stored_files"

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    uploader_id = Column(String, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    original_filename = Column(String, nullable=False)
    stored_filename = Column(String, nullable=False, unique=True)  # "{file_id}_{safe_name}" under UPLOAD_DIR
    content_type = Column(String, nullable=False)
    size_bytes = Column(Integer, nullable=False)
    created_at = Column(DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc))


class CourseResource(Base):
    """A teacher or student attachment on one dated class, aggregated per subject in the resource library.

    `class_session_id` is the canonical id of the lecture (lowest sibling id), so a lecture's material is
    shared by every subgroup. `author_attended_session` is a snapshot taken when the row is created.
    """

    __tablename__ = "course_resources"

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    class_session_id = Column(String, ForeignKey("class_sessions.id", ondelete="CASCADE"), nullable=False, index=True)
    subject = Column(String, nullable=False, index=True)
    author_id = Column(String, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    author_role = Column(String, nullable=False)  # "teacher" | "student"
    resource_type = Column(String, nullable=False)  # "slides" | "lab_sheet" | "student_notes" | "study_guide" | "link"
    title = Column(String, nullable=False)
    description = Column(String, nullable=True)
    stored_file_id = Column(String, ForeignKey("stored_files.id", ondelete="SET NULL"), nullable=True, index=True)
    external_url = Column(String, nullable=True)
    author_attended_session = Column(Boolean, default=False, nullable=False)
    is_teacher_verified = Column(Boolean, default=False, nullable=False)
    verified_by_teacher_id = Column(String, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    is_pinned = Column(Boolean, default=False, nullable=False)
    created_at = Column(DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc))


class SessionBroadcast(Base):
    """A teacher broadcast for one class. Schedule overrides are derived from these rows at read time.

    ClassSession rows stay as scraped, so refresh_schedule never has to undo an override. Soft-deleted
    rows keep the audit trail and are skipped when effective values are computed.
    """

    __tablename__ = "session_broadcasts"

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    class_session_id = Column(
        String,
        ForeignKey("class_sessions.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )  # canonical session id (see session_groups.canonical_session_id)
    teacher_id = Column(String, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    category = Column(String, nullable=False, default="general")  # general | room_change | delayed_start | cancelled
    message = Column(String, nullable=False)
    apply_schedule_override = Column(Boolean, nullable=False, default=False)
    original_room = Column(String, nullable=True)
    new_room = Column(String, nullable=True)
    delay_minutes = Column(Integer, nullable=True)
    is_cancelled = Column(Boolean, nullable=False, default=False)
    created_at = Column(DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc))
    is_deleted = Column(Boolean, nullable=False, default=False)


class BonusPointEntry(Base):
    """Append-only ledger of in-class activity points awarded by a teacher.

    Mistakes are corrected by voiding (``is_voided``), never by deleting, so the audit trail stays intact.
    ``class_session_id`` is the canonical session id (see session_groups.canonical_session_id).
    """

    __tablename__ = "bonus_point_entries"

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    student_id = Column(String, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    teacher_id = Column(String, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    class_session_id = Column(
        String,
        ForeignKey("class_sessions.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    subject = Column(String, nullable=False, index=True)
    class_type = Column(String, nullable=False)  # Curs | Seminar | Laborator | Other
    points = Column(Float, nullable=False)
    reason = Column(String, nullable=True)  # required when points < 0
    source_type = Column(String, nullable=False, default="manual")
    is_voided = Column(Boolean, nullable=False, default=False)
    created_at = Column(DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc))


class LabMilestoneDefinition(Base):
    """One column of a teacher's lab matrix for a subject and group scope (e.g. "Lab 3" for "933/1")."""

    __tablename__ = "lab_milestone_definitions"

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    teacher_id = Column(String, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    subject = Column(String, nullable=False, index=True)
    group_scope = Column(String, nullable=False, index=True)  # "933/1", "933", or a year code such as "IE3"
    order_index = Column(Integer, nullable=False)
    title = Column(String, nullable=False)
    max_points = Column(Float, nullable=False, default=10.0)
    due_week = Column(Integer, nullable=True)  # 1-based teaching week
    penalty_per_week = Column(Float, nullable=False, default=1.0)
    max_penalty = Column(Float, nullable=True)


class LabCheckpointGrade(Base):
    """One cell of the matrix: a student's result on one milestone. Penalty fields follow lab_matrix.py."""

    __tablename__ = "lab_checkpoint_grades"
    __table_args__ = (UniqueConstraint("milestone_id", "student_id", name="uq_lab_grade_milestone_student"),)

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    milestone_id = Column(
        String,
        ForeignKey("lab_milestone_definitions.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    student_id = Column(String, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    graded_by_teacher_id = Column(String, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    class_session_id = Column(String, ForeignKey("class_sessions.id", ondelete="SET NULL"), nullable=True)
    status = Column(String, nullable=False, default="not_submitted")
    raw_score = Column(Float, nullable=True)
    submitted_week = Column(Integer, nullable=True)
    weeks_late = Column(Integer, nullable=False, default=0)
    penalty_applied = Column(Float, nullable=False, default=0.0)
    penalty_waived = Column(Boolean, nullable=False, default=False)
    manual_penalty = Column(Float, nullable=True)
    penalty_source = Column(String, nullable=False, default="auto")  # auto | manual | waived
    final_score = Column(Float, nullable=True)
    feedback = Column(String, nullable=True)
    updated_at = Column(DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc))


class LivePoll(Base):
    """A live poll (ungraded) or pop quiz (graded) opened by a teacher for one lab, lecture or seminar.

    `class_session_id` is the canonical session id. Quizzes are never anonymous (enforced by the endpoint).
    """

    __tablename__ = "live_polls"

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    class_session_id = Column(String, ForeignKey("class_sessions.id", ondelete="CASCADE"), nullable=False, index=True)
    teacher_id = Column(String, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    subject = Column(String, nullable=False, index=True)
    class_type = Column(String, nullable=True)
    mode = Column(String, nullable=False)  # poll | quiz
    selection_mode = Column(String, nullable=False, default="single_choice")  # single_choice | multi_choice
    question = Column(String, nullable=False)
    is_anonymous = Column(Boolean, nullable=False, default=True)
    partial_credit = Column(Boolean, nullable=False, default=False)
    max_points = Column(Float, nullable=False, default=1.0)  # 0.0 for polls
    status = Column(String, nullable=False, default="open")  # open | closed
    duration_seconds = Column(Integer, nullable=True)  # None = closed manually
    opened_at = Column(DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc))
    expires_at = Column(DateTime(timezone=True), nullable=True)
    closed_at = Column(DateTime(timezone=True), nullable=True)


class LivePollOption(Base):
    __tablename__ = "live_poll_options"

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    poll_id = Column(String, ForeignKey("live_polls.id", ondelete="CASCADE"), nullable=False, index=True)
    order_index = Column(Integer, nullable=False)
    text = Column(String, nullable=False)
    is_correct = Column(Boolean, nullable=False, default=False)  # never sent to students while the poll is open


class QuizResponse(Base):
    """One submission. `user_id` is always set for quizzes. Anonymous polls store it as NULL, and `voter_hash`
    keeps one vote per student either way."""

    __tablename__ = "quiz_responses"
    __table_args__ = (UniqueConstraint("poll_id", "voter_hash", name="uq_quiz_response_poll_voter"),)

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    poll_id = Column(String, ForeignKey("live_polls.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id = Column(String, ForeignKey("users.id", ondelete="CASCADE"), nullable=True, index=True)
    voter_hash = Column(String, nullable=False)
    class_session_id = Column(String, ForeignKey("class_sessions.id", ondelete="CASCADE"), nullable=False, index=True)
    selected_option_ids = Column(JSON, nullable=False)
    is_correct = Column(Boolean, nullable=True)  # None for polls
    points_earned = Column(Float, nullable=False, default=0.0)
    max_points = Column(Float, nullable=False, default=0.0)
    submitted_at = Column(DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc))


class QAQuestion(Base):
    """An anonymous question on a class's live Q&A wall (feature 11). There is no author column: the server never
    stores who asked. Upvotes link to a student only through QAUpvoteDigest, which is never returned."""

    __tablename__ = "qa_questions"

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    class_session_id = Column(String, ForeignKey("class_sessions.id", ondelete="CASCADE"), nullable=False, index=True)
    subject = Column(String, nullable=False, index=True)  # denormalized for the subject archive
    body = Column(String, nullable=False)
    upvote_count = Column(Integer, nullable=False, default=1)  # the author's own question starts at 1
    is_answered = Column(Boolean, nullable=False, default=False)
    teacher_reply = Column(String, nullable=True)
    is_pinned = Column(Boolean, nullable=False, default=False)
    is_hidden = Column(Boolean, nullable=False, default=False)  # teacher moderation, a soft delete
    created_at = Column(DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc))


class QAUpvoteDigest(Base):
    """One row per (question, student) upvote. `voter_digest` is the keyed hash from `qa.voter_digest`."""

    __tablename__ = "qa_upvote_digests"
    __table_args__ = (UniqueConstraint("question_id", "voter_digest", name="uq_qa_upvote_digest"),)

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    question_id = Column(String, ForeignKey("qa_questions.id", ondelete="CASCADE"), nullable=False, index=True)
    voter_digest = Column(String, nullable=False)


class CompletedElective(Base):
    """A student's verified completion of an optional course (feature 12). Unlocks a review of that course.

    `verification_method` is "attendance" (automatic, from regular Present classes) or "teacher" (seeded or verified
    by a teacher). The subject is the canonical optional-course name.
    """

    __tablename__ = "completed_electives"
    __table_args__ = (UniqueConstraint("user_id", "subject", name="uq_completed_elective_user_subject"),)

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    user_id = Column(String, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    subject = Column(String, nullable=False, index=True)
    verification_method = Column(String, nullable=False)  # attendance | teacher
    verified_by_teacher_id = Column(String, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    academic_year_label = Column(String, nullable=True)
    verified_at = Column(DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc))


class ElectiveReview(Base):
    """One review per verified student per course, editable by its author. `user_id` exists only for ownership and
    uniqueness. It is never part of a public response."""

    __tablename__ = "elective_reviews"
    __table_args__ = (UniqueConstraint("user_id", "subject", name="uq_elective_review_user_subject"),)

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    user_id = Column(String, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    subject = Column(String, nullable=False, index=True)
    verification_badge = Column(String, nullable=False)  # Attendance-Verified | Teacher-Verified
    reviewer_year_code = Column(String, nullable=True)
    workload_rating = Column(Integer, nullable=False)  # 1 light .. 5 heavy
    project_heaviness = Column(Integer, nullable=False)  # 1 none .. 5 major project
    quality_rating = Column(Integer, nullable=False)  # 1 .. 5
    exam_format = Column(String, nullable=False)
    would_recommend = Column(Boolean, nullable=False)
    comment = Column(String, nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc))


class ExamSession(Base):
    """An exam, retake, or colloquium published by a teacher (feature 13). Exams never trigger the attendance
    heartbeat."""

    __tablename__ = "exam_sessions"

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    teacher_id = Column(String, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    subject = Column(String, nullable=False, index=True)
    exam_type = Column(String, nullable=False)  # Exam | Retake | Colocviu
    target_scope = Column(String, nullable=False, index=True)  # IE3, 933, 933/1, 931-932, optional, retake_pool
    start_time = Column(DateTime(timezone=True), nullable=False, index=True)
    end_time = Column(DateTime(timezone=True), nullable=False)
    primary_room = Column(String, nullable=False)  # a Classroom.room_code
    building_name = Column(String, nullable=True)
    seat_splits = Column(JSON, nullable=False, default=list)  # [{"label": "931-932 (A-M)", "room": "C310"}, ...]
    seat_split_note = Column(String, nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc))


class StudentPinnedRetake(Base):
    """A retake subject a student pinned from a prior year. Changes nothing on the student's group."""

    __tablename__ = "student_pinned_retakes"
    __table_args__ = (UniqueConstraint("student_id", "subject", name="uq_student_pinned_retake"),)

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    student_id = Column(String, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    subject = Column(String, nullable=False)
    pinned_at = Column(DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc))


class OfficeHourRule(Base):
    """A weekly recurring block a teacher opens for office hours. Sliced into 15-minute slots on read."""

    __tablename__ = "office_hour_rules"

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    teacher_id = Column(String, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    day_of_week = Column(Integer, nullable=False)  # 0=Monday .. 6=Sunday, campus local
    start_time_local = Column(String, nullable=False)  # "HH:MM" in CAMPUS_TIMEZONE
    end_time_local = Column(String, nullable=False)  # "HH:MM", at least 15 minutes after the start
    slot_minutes = Column(Integer, nullable=False, default=15)
    location_type = Column(String, nullable=False)  # in_person | online
    room = Column(String, nullable=True)  # a Classroom.room_code (in_person)
    building_name = Column(String, nullable=True)
    meeting_url = Column(String, nullable=True)  # the meeting link (online)
    notes = Column(String, nullable=True)
    is_active = Column(Boolean, nullable=False, default=True)  # deactivating keeps past bookings
    created_at = Column(DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc))


class OfficeHourBooking(Base):
    """One dated 15-minute consultation. Two partial unique indexes keep it free of double bookings."""

    __tablename__ = "office_hour_bookings"
    __table_args__ = (
        Index(
            "uq_office_hour_teacher_slot",
            "teacher_id",
            "slot_start",
            unique=True,
            sqlite_where=text("status = 'confirmed'"),
            postgresql_where=text("status = 'confirmed'"),
        ),
        Index(
            "uq_office_hour_student_slot",
            "student_id",
            "slot_start",
            unique=True,
            sqlite_where=text("status = 'confirmed'"),
            postgresql_where=text("status = 'confirmed'"),
        ),
    )

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    rule_id = Column(String, ForeignKey("office_hour_rules.id", ondelete="SET NULL"), nullable=True)
    teacher_id = Column(String, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    student_id = Column(String, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    slot_start = Column(DateTime(timezone=True), nullable=False, index=True)  # exact UTC start
    slot_end = Column(DateTime(timezone=True), nullable=False)
    location_type = Column(String, nullable=False)  # snapshot at booking time
    location_detail = Column(String, nullable=False)  # room and building, or the meeting link
    agenda_note = Column(String, nullable=False)
    status = Column(String, nullable=False, default="confirmed")  # confirmed | cancelled
    cancelled_by = Column(String, nullable=True)  # student | teacher
    cancellation_reason = Column(String, nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc))
