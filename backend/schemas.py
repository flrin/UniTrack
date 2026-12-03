from datetime import datetime
from typing import Dict, List, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from office_hours import clean_agenda, validate_window
from qa import normalize_body


TEAMS_CLASS_TYPES = {"curs": "Curs", "laborator": "Laborator", "seminar": "Seminar"}


class CommuteLegItem(BaseModel):
    """A back-to-back class pair in different buildings, with travel estimate and leave-by time."""

    from_class_id: str
    from_subject: str
    from_building: str
    from_room: Optional[str] = None
    from_end_time: datetime
    to_class_id: str
    to_subject: str
    to_building: str
    to_room: Optional[str] = None
    to_start_time: datetime
    to_lat: float  # destination coordinates, for the "Open in Maps" link
    to_lng: float
    gap_minutes: int
    distance_meters: int
    walking_minutes: int
    bus_minutes: int
    recommended_mode: Literal["walk", "bus"]
    recommended_minutes: int
    buffer_minutes: int
    leave_by_time: datetime
    tight_connection: bool
    source: Literal["heuristic", "google_distance_matrix"]


class ClassroomItem(BaseModel):
    room_code: str
    building_name: str
    building_group: str
    target_lat: float
    target_lng: float


class FreeRoomItem(BaseModel):
    room_code: str
    building_name: str
    building_group: str
    target_lat: float
    target_lng: float
    status: str  # "free_now" | "free_soon"
    status_label: str
    free_until_time: Optional[str] = None  # "14:00"
    free_for_minutes: Optional[int] = None
    free_in_minutes: Optional[int] = None
    distance_meters: Optional[float] = None
    next_class_subject: Optional[str] = None


class TeamsChannelSummary(BaseModel):
    id: str
    subject: str
    class_type: Optional[str] = None
    required_group: Optional[str] = None
    team_code: Optional[str] = None
    channel_url: Optional[str] = None
    note: Optional[str] = None


class TeacherTeamsUpsertPayload(BaseModel):
    subject: str = Field(..., max_length=255)
    class_type: Optional[str] = None  # None/"" = any class type; else Curs | Laborator | Seminar
    required_group: Optional[str] = Field(None, max_length=32)  # None/"" = all groups
    team_code: Optional[str] = Field(None, max_length=32)
    channel_url: Optional[str] = Field(None, max_length=512)
    note: Optional[str] = Field(None, max_length=280)

    @field_validator("subject", "required_group", "team_code", "channel_url", "note")
    @classmethod
    def _strip_text(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        stripped = value.strip()
        return stripped or None

    @field_validator("subject")
    @classmethod
    def _subject_required(cls, value: Optional[str]) -> str:
        if not value:
            raise ValueError("subject must not be empty")
        return value

    @field_validator("class_type", mode="before")
    @classmethod
    def _normalize_class_type(cls, value: Optional[str]) -> Optional[str]:
        if value is None or not str(value).strip():
            return None
        canonical = TEAMS_CLASS_TYPES.get(str(value).strip().lower())
        if canonical is None:
            raise ValueError("class_type must be one of Curs, Laborator, Seminar")
        return canonical

    @model_validator(mode="after")
    def _require_link_and_valid_url(self):
        if not self.team_code and not self.channel_url:
            raise ValueError("Provide a Teams join code, a channel URL, or both")
        if self.channel_url and not self.channel_url.lower().startswith(("https://", "http://")):
            raise ValueError("channel_url must start with https:// or http://")
        return self


class StudentConfigPayload(BaseModel):
    group: str = Field(..., pattern=r"^\d{3,4}/\d+$")
    optionals: List[str] = []


class CheckInPayload(BaseModel):
    class_id: str
    user_lat: float
    user_lng: float


BroadcastCategory = Literal["general", "room_change", "delayed_start", "cancelled"]


class BroadcastCreatePayload(BaseModel):
    """Teacher broadcast. Schedule overrides apply only with `apply_schedule_override=True`."""

    class_id: str = Field(min_length=1)
    category: BroadcastCategory = "general"
    message: str = Field(min_length=1, max_length=500)
    apply_schedule_override: bool = False
    new_room: Optional[str] = Field(default=None, max_length=32)
    delay_minutes: Optional[int] = Field(default=None, ge=1, le=240)

    @field_validator("message")
    @classmethod
    def _strip_message(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("message must not be blank")
        return stripped

    @field_validator("new_room")
    @classmethod
    def _strip_room(cls, value: Optional[str]) -> Optional[str]:
        return value.strip() or None if value is not None else None

    @model_validator(mode="after")
    def _check_override(self):
        if not self.apply_schedule_override:
            return self
        if self.category == "general":
            raise ValueError("general notices cannot change the schedule")
        if self.category == "room_change" and not self.new_room:
            raise ValueError("new_room is required for a room change")
        if self.category == "delayed_start" and self.delay_minutes is None:
            raise ValueError("delay_minutes is required for a delayed start")
        if self.category == "cancelled" and (self.new_room or self.delay_minutes):
            raise ValueError("a cancellation takes no room or delay")
        return self


class BroadcastItem(BaseModel):
    id: str
    class_session_id: str
    subject: Optional[str] = None
    category: BroadcastCategory
    message: str
    apply_schedule_override: bool
    original_room: Optional[str] = None
    new_room: Optional[str] = None
    delay_minutes: Optional[int] = None
    is_cancelled: bool = False
    created_at: datetime
    teams: Optional[TeamsChannelSummary] = None


class BroadcastDeleteResult(BaseModel):
    id: str
    reverted: bool


ResourceType = Literal["slides", "lab_sheet", "student_notes", "study_guide", "link"]
# Official material (slides, lab sheets) is teacher-only. Students share the rest.
STUDENT_RESOURCE_TYPES = frozenset({"student_notes", "study_guide", "link"})


class CourseResourceCreatePayload(BaseModel):
    """A class attachment: an uploaded file, an external link, or both."""

    title: str = Field(min_length=1, max_length=120)
    description: Optional[str] = Field(default=None, max_length=500)
    resource_type: ResourceType
    stored_file_id: Optional[str] = Field(default=None, max_length=64)
    external_url: Optional[str] = Field(default=None, max_length=512)

    @field_validator("title")
    @classmethod
    def _strip_title(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("title must not be blank")
        return stripped

    @field_validator("description", "stored_file_id", "external_url")
    @classmethod
    def _blank_to_none(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        return value.strip() or None

    @field_validator("external_url")
    @classmethod
    def _http_only(cls, value: Optional[str]) -> Optional[str]:
        if value is not None and not value.lower().startswith(("http://", "https://")):
            raise ValueError("external_url must start with http:// or https://")
        return value

    @model_validator(mode="after")
    def _needs_content(self):
        if not self.stored_file_id and not self.external_url:
            raise ValueError("attach a file or provide an external_url")
        return self


class StoredFileItem(BaseModel):
    file_id: str
    filename: str
    content_type: str
    size_bytes: int
    download_url: str


class CourseResourceItem(BaseModel):
    id: str
    class_session_id: str
    subject: str
    resource_type: ResourceType
    title: str
    description: Optional[str] = None
    author_name: str
    author_role: Literal["teacher", "student"]
    author_attended_session: bool = False
    is_teacher_verified: bool = False
    is_pinned: bool = False
    external_url: Optional[str] = None
    file: Optional[StoredFileItem] = None
    session_date: Optional[str] = None
    session_time: Optional[str] = None
    class_type: Optional[str] = None
    created_at: datetime
    can_manage: bool = False  # may delete
    can_verify: bool = False  # may verify and pin (teaches the subject)


class CourseResourceVerifyPayload(BaseModel):
    is_teacher_verified: bool
    is_pinned: Optional[bool] = None


class ResourceDeleteResult(BaseModel):
    id: str
    file_removed: bool


class DownloadTokenResponse(BaseModel):
    url: str


class StudentScheduleItem(BaseModel):
    class_id: str
    subject: str
    time: str
    building_name: str
    room: Optional[str] = None
    class_type: Optional[str] = None
    target_lat: float
    target_lng: float
    start_time: datetime
    end_time: datetime
    status: str = "Pending"
    teams: Optional[TeamsChannelSummary] = None
    effective_start_time: Optional[datetime] = None
    effective_end_time: Optional[datetime] = None
    delay_minutes: int = 0
    is_cancelled: bool = False
    latest_broadcast: Optional[BroadcastItem] = None
    scheduled_room: Optional[str] = None  # room from the timetable scrape, before any override


class ClassSessionSchema(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    subject: str
    start_time: datetime
    end_time: datetime
    building_name: str
    target_lat: float
    target_lng: float
    radius_meters: float = 100.0
    required_group: str
    is_optional: bool = False
    room: Optional[str] = None
    teacher_name: Optional[str] = None
    frequency: Optional[str] = None
    class_type: Optional[str] = None


class UserSchema(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    name: str
    role: str
    group: Optional[str] = None
    optionals: List[str] = []


class AttendanceRecordSchema(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    user_id: str
    class_session_id: str
    status: str
    check_in_time: Optional[datetime] = None
    last_seen_at: Optional[datetime] = None
    override: bool = False


class TeacherClassItem(BaseModel):
    class_id: str
    id: str
    subject: str
    group: str
    required_group: str
    time: str
    building_name: str
    room: Optional[str] = None
    class_type: Optional[str] = None
    is_optional: bool = False
    start_time: datetime
    end_time: datetime
    teams: Optional[TeamsChannelSummary] = None
    effective_start_time: Optional[datetime] = None
    effective_end_time: Optional[datetime] = None
    delay_minutes: int = 0
    is_cancelled: bool = False
    latest_broadcast: Optional[BroadcastItem] = None
    scheduled_room: Optional[str] = None  # room from the timetable scrape, before any override


class RosterStudentItem(BaseModel):
    id: str
    student_id: str
    user_id: str
    name: str
    group: str
    status: str
    override: bool = False
    last_seen_seconds_ago: Optional[int] = None
    session_bonus_points: float = 0.0  # points awarded in this session (non-voided)
    subject_activity_total: float = 0.0  # semester bonus points for this subject (non-voided)
    is_visitor: bool = False  # checked in through a visiting lab (feature 09), from another group


class TeacherOverridePayload(BaseModel):
    class_id: str
    student_id: Optional[str] = None
    user_id: Optional[str] = None
    status: Optional[str] = "Present"


NewsCategory = Literal["Scholarships", "Internships", "Tuition/Admin", "Schedule/Exams", "General"]


class AnnouncementItem(BaseModel):
    """One faculty announcement, with the caller's read state."""

    id: str
    title: str
    summary: Optional[str] = None
    url: str
    language: str
    source_section: str
    category: str
    published_at: Optional[datetime] = None
    scraped_at: datetime
    is_read: bool = False


class NewsFeedResponse(BaseModel):
    items: List[AnnouncementItem]
    unread_count: int


class NewsReadResult(BaseModel):
    unread_count: int


class NewsRefreshResult(BaseModel):
    created: int
    total: int
    failed_sources: List[str] = Field(default_factory=list)


# ---------------------------------------------------------------------------
# Bonus points and activity scores (feature 07)
# ---------------------------------------------------------------------------

class BonusPointAwardPayload(BaseModel):
    class_id: str
    student_id: str
    points: float = Field(..., allow_inf_nan=False, ge=-100.0, le=100.0)
    reason: Optional[str] = Field(None, max_length=240)

    @model_validator(mode="after")
    def _validate_points_and_reason(self):
        if self.points == 0:
            raise ValueError("points must be non-zero")
        self.reason = (self.reason or "").strip() or None
        if self.points < 0 and self.reason is None:
            raise ValueError("a reason is required when removing points")
        return self


class BonusPointLogItem(BaseModel):
    id: str
    student_id: str
    student_name: str
    teacher_id: str
    teacher_name: str
    class_session_id: str
    session_date: datetime
    subject: str
    class_type: str
    points: float
    reason: Optional[str] = None
    is_voided: bool
    created_at: datetime


class BonusPointResult(BaseModel):
    """The entry that was written or voided, plus the student's refreshed totals."""
    entry: BonusPointLogItem
    session_bonus_points: float
    subject_activity_total: float


class BonusPointSummaryItem(BaseModel):
    student_id: str
    student_name: str
    group: str
    subject: str
    total_points: float
    breakdown_by_type: Dict[str, float]


class QuizEntryItem(BaseModel):
    """One graded pop-quiz response, itemized in the student's activity view (feature 10)."""

    poll_id: str
    question: str
    points_earned: float
    max_points: float
    submitted_at: datetime


class SubjectActivitySummary(BaseModel):
    subject: str
    bonus_total: float
    breakdown_by_type: Dict[str, float]
    quiz_total: float = 0.0  # pop-quiz points (feature 10)
    lab_total: float = 0.0  # filled by feature 08
    continuous_total: float
    entries: List[BonusPointLogItem]
    quiz_entries: List[QuizEntryItem] = []


# ---------------------------------------------------------------------------
# Lab milestone matrix (feature 08)
# ---------------------------------------------------------------------------

LabGradeStatus = Literal["not_submitted", "in_progress", "completed", "excused"]


class LabMilestoneItem(BaseModel):
    id: str
    subject: str
    group_scope: str
    order_index: int
    title: str
    max_points: float
    due_week: Optional[int] = None
    penalty_per_week: float
    max_penalty: Optional[float] = None


class LabMilestoneInput(BaseModel):
    """One milestone in a bulk update. A missing `id` adds a new milestone."""
    id: Optional[str] = None
    title: str = Field(..., min_length=1, max_length=80)
    max_points: float = Field(10.0, gt=0, le=100, allow_inf_nan=False)
    due_week: Optional[int] = Field(None, ge=1, le=30)
    penalty_per_week: float = Field(1.0, ge=0, le=20, allow_inf_nan=False)
    max_penalty: Optional[float] = Field(None, ge=0, le=100, allow_inf_nan=False)

    @field_validator("title")
    @classmethod
    def _strip_title(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("title must not be blank")
        return cleaned


class LabMilestonesPayload(BaseModel):
    subject: str = Field(..., min_length=1, max_length=120)
    group_scope: str = Field(..., min_length=1, max_length=40)
    milestones: List[LabMilestoneInput] = Field(..., min_length=1, max_length=20)


class LabMilestonesUpdateResult(BaseModel):
    milestones: List[LabMilestoneItem]
    recalculated: int
    skipped_manual: int
    skipped_waived: int


class LabCheckpointGradeItem(BaseModel):
    id: str
    milestone_id: str
    student_id: str
    status: str
    raw_score: Optional[float] = None
    submitted_week: Optional[int] = None
    due_week: Optional[int] = None
    weeks_late: int
    penalty_applied: float
    penalty_waived: bool
    penalty_source: str
    manual_penalty: Optional[float] = None
    final_score: Optional[float] = None
    feedback: Optional[str] = None
    graded_by_teacher_id: Optional[str] = None
    updated_at: datetime


class LabGradePayload(BaseModel):
    milestone_id: str
    student_id: str
    class_session_id: Optional[str] = None
    status: LabGradeStatus = "completed"
    raw_score: Optional[float] = Field(None, ge=0, le=100, allow_inf_nan=False)
    submitted_week: Optional[int] = Field(None, ge=1, le=30)
    penalty_waived: bool = False
    manual_penalty: Optional[float] = Field(None, ge=0, le=100, allow_inf_nan=False)
    feedback: Optional[str] = Field(None, max_length=500)


class LabGradeResult(BaseModel):
    grade: LabCheckpointGradeItem
    total_score: float


class LabMatrixRow(BaseModel):
    student_id: str
    student_name: str
    group: str
    total_score: float
    max_possible_score: float
    grades_by_milestone: Dict[str, LabCheckpointGradeItem]


class LabMatrixResponse(BaseModel):
    subject: str
    group_scope: str
    current_teaching_week: Optional[int] = None
    milestones: List[LabMilestoneItem]
    rows: List[LabMatrixRow]


class StudentLabMilestoneItem(BaseModel):
    milestone: LabMilestoneItem
    grade: Optional[LabCheckpointGradeItem] = None


class StudentLabProgressItem(BaseModel):
    subject: str
    completed_count: int
    milestone_count: int
    total_score: float
    max_possible_score: float
    milestones: List[StudentLabMilestoneItem]


# ---------------------------------------------------------------------------
# Lab demo queue and visiting labs (feature 09)
# ---------------------------------------------------------------------------


class VisitingLabItem(BaseModel):
    """A running lab of a subject the student takes, in another group, that they may visit to demo past milestones."""

    class_id: str
    subject: str
    group: str
    time: str
    room: Optional[str] = None
    building_name: str
    target_lat: float
    target_lng: float
    already_checked_in: bool = False


class VisitingCheckinResult(BaseModel):
    status: str
    distance_meters: float


class QueueJoinPayload(BaseModel):
    note: str = Field(..., max_length=500)
    milestone_id: Optional[str] = None
    attachment_file_id: Optional[str] = None

    @field_validator("note")
    @classmethod
    def _strip_note(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("A note is required when joining the queue")
        return cleaned


class QueueGradePayload(BaseModel):
    """Optional grade written to the lab matrix when a queued student is finished. The student and session come from the ticket."""

    milestone_id: Optional[str] = None  # defaults to the ticket's milestone
    status: LabGradeStatus = "completed"
    raw_score: Optional[float] = Field(None, ge=0, le=100, allow_inf_nan=False)
    submitted_week: Optional[int] = Field(None, ge=1, le=30)
    penalty_waived: bool = False
    manual_penalty: Optional[float] = Field(None, ge=0, le=100, allow_inf_nan=False)
    feedback: Optional[str] = Field(None, max_length=500)


class QueueTicketItem(BaseModel):
    id: str
    class_session_id: str
    status: str
    is_mine: bool = False
    is_makeup_visit: bool = False
    # Student identity and the note are shown to the teacher and to the ticket's own student only.
    student_id: Optional[str] = None
    student_name: Optional[str] = None
    student_group: Optional[str] = None
    note: Optional[str] = None
    milestone_id: Optional[str] = None
    milestone_title: Optional[str] = None
    attachment_file_id: Optional[str] = None
    attachment_download_url: Optional[str] = None
    queue_position: Optional[int] = None  # 1-based rank among waiting tickets
    estimated_wait_minutes: Optional[int] = None
    deferred_count: int = 0
    joined_at: datetime
    called_at: Optional[datetime] = None
    completed_at: Optional[datetime] = None


class LabQueueSnapshot(BaseModel):
    class_id: str
    current_grading: Optional[QueueTicketItem] = None
    waiting: List[QueueTicketItem]
    recent_done: List[QueueTicketItem]
    avg_minutes_per_student: float
    my_ticket: Optional[QueueTicketItem] = None


# ---------------------------------------------------------------------------
# Live polls and pop quizzes (feature 10)
# ---------------------------------------------------------------------------

PollMode = Literal["poll", "quiz"]
PollSelectionMode = Literal["single_choice", "multi_choice"]


class PollOptionDraft(BaseModel):
    text: str = Field(..., min_length=1, max_length=200)
    is_correct: bool = False

    @field_validator("text")
    @classmethod
    def _strip_text(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("An option cannot be empty")
        return cleaned


class PollCreatePayload(BaseModel):
    class_id: str
    mode: PollMode
    selection_mode: PollSelectionMode = "single_choice"
    question: str = Field(..., min_length=1, max_length=300)
    options: List[PollOptionDraft] = Field(..., min_length=2, max_length=8)
    is_anonymous: bool = True
    partial_credit: bool = False
    max_points: float = Field(1.0, gt=0, le=100, allow_inf_nan=False)
    duration_seconds: Optional[int] = None  # None = close manually

    @model_validator(mode="after")
    def _apply_mode_rules(self):
        self.question = self.question.strip()
        if not self.question:
            raise ValueError("The question cannot be empty")
        if self.mode == "poll":
            # Polls are ungraded: no correct answers, no points, no partial credit.
            for option in self.options:
                option.is_correct = False
            self.max_points = 0.0
            self.partial_credit = False
        else:
            # Quizzes are never anonymous, so every graded response has a student.
            self.is_anonymous = False
            correct = sum(1 for option in self.options if option.is_correct)
            if correct < 1:
                raise ValueError("A pop quiz needs at least one correct option")
            if self.selection_mode == "single_choice" and correct != 1:
                raise ValueError("A single-choice quiz has exactly one correct option")
            if self.selection_mode == "single_choice":
                self.partial_credit = False
        if self.duration_seconds is not None and not 15 <= self.duration_seconds <= 1800:
            raise ValueError("The timer must be between 15 seconds and 30 minutes")
        return self


class PollExtendPayload(BaseModel):
    add_seconds: int = Field(..., ge=10, le=600)


class PollRespondPayload(BaseModel):
    option_ids: List[str] = Field(..., min_length=1, max_length=8)


class PollOptionItem(BaseModel):
    id: str
    text: str
    order_index: int
    count: int = 0  # 0 while results are hidden
    percentage: float = 0.0
    is_correct: Optional[bool] = None  # only revealed to the teacher, or after the poll closes


class PollMyResponse(BaseModel):
    selected_option_ids: List[str]
    points_earned: Optional[float] = None  # hidden until the quiz closes
    is_correct: Optional[bool] = None
    submitted_at: datetime


class PollItem(BaseModel):
    id: str
    class_session_id: str
    subject: str
    class_type: Optional[str] = None
    mode: PollMode
    selection_mode: PollSelectionMode
    question: str
    is_anonymous: bool
    partial_credit: bool
    max_points: float
    status: str
    duration_seconds: Optional[int] = None
    opened_at: datetime
    expires_at: Optional[datetime] = None
    closed_at: Optional[datetime] = None
    total_responses: int = 0
    results_visible: bool = False  # counts shown to this viewer
    options: List[PollOptionItem]
    my_response: Optional[PollMyResponse] = None


class PollResultRow(BaseModel):
    student_id: Optional[str] = None  # None for anonymous polls, which never reach this list
    student_name: str
    group: str
    selected_option_ids: List[str]
    points_earned: Optional[float] = None
    is_correct: Optional[bool] = None
    submitted_at: datetime


class PollResultsResponse(BaseModel):
    poll: PollItem
    responses: List[PollResultRow]


class QACreatePayload(BaseModel):
    body: str = Field(..., max_length=2000)  # a hard ceiling before stripping; normalize_body enforces 3 to 500

    @field_validator("body")
    @classmethod
    def _check_body(cls, value: str) -> str:
        return normalize_body(value)


class QAModerationPayload(BaseModel):
    """Teacher moderation. Only the fields present in the request change; `teacher_reply: null` clears the reply."""

    is_answered: Optional[bool] = None
    teacher_reply: Optional[str] = Field(None, max_length=500)
    is_pinned: Optional[bool] = None
    is_hidden: Optional[bool] = None

    @field_validator("teacher_reply")
    @classmethod
    def _strip_reply(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        return value.strip() or None


class QAQuestionItem(BaseModel):
    """A question as any viewer may see it. It carries no author field, by design."""

    id: str
    class_session_id: str
    subject: str
    body: str
    upvote_count: int
    is_answered: bool
    teacher_reply: Optional[str] = None
    is_pinned: bool
    is_hidden: bool
    created_at: datetime
    has_upvoted: bool = False  # for the viewer only; never tells who else voted


class QAArchiveDay(BaseModel):
    session_date: str  # YYYY-MM-DD, the day the questions were asked
    questions: List[QAQuestionItem]


ElectiveExamFormat = Literal["Written", "Oral", "Project", "Continuous", "Mixed"]


class ElectiveReviewPayload(BaseModel):
    subject: str = Field(..., min_length=1, max_length=200)
    workload_rating: int = Field(..., ge=1, le=5)  # 1 light .. 5 heavy
    project_heaviness: int = Field(..., ge=1, le=5)  # 1 none .. 5 major project
    quality_rating: int = Field(..., ge=1, le=5)
    exam_format: ElectiveExamFormat
    would_recommend: bool
    comment: Optional[str] = Field(None, max_length=800)
    reviewer_year_code: Optional[str] = Field(None, max_length=10)  # e.g. "IE3", cohort context only

    @field_validator("comment", "reviewer_year_code")
    @classmethod
    def _strip_optional(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        return value.strip() or None


class ElectiveReviewItem(BaseModel):
    """The student's own review. Shown only to its author."""

    id: str
    subject: str
    verification_badge: str
    reviewer_year_code: Optional[str] = None
    workload_rating: int
    project_heaviness: int
    quality_rating: int
    exam_format: str
    would_recommend: bool
    comment: Optional[str] = None
    created_at: datetime
    updated_at: datetime


class PublicElectiveReviewItem(BaseModel):
    """An anonymous review. There is no user id, name, or other identifier here, by design."""

    verification_badge: str
    reviewer_year_code: Optional[str] = None
    workload_rating: int
    project_heaviness: int
    quality_rating: int
    exam_format: str
    would_recommend: bool
    comment: Optional[str] = None
    created_at: datetime


class ElectiveCourseInsights(BaseModel):
    subject: str
    review_count: int
    avg_workload: Optional[float] = None
    avg_project_heaviness: Optional[float] = None
    avg_quality: Optional[float] = None
    recommend_percent: Optional[float] = None
    common_exam_formats: List[str]
    reviews: List[PublicElectiveReviewItem]  # the newest ten


class ElectiveEligibilityItem(BaseModel):
    subject: str
    eligible: bool
    badge: Optional[str] = None
    present_count: int
    required_count: int
    my_review: Optional[ElectiveReviewItem] = None


class ElectiveVerifyPayload(BaseModel):
    student_id: str = Field(..., min_length=1, max_length=64)
    subject: str = Field(..., min_length=1, max_length=200)
    academic_year_label: Optional[str] = Field(None, max_length=20)


class ElectiveVerifyResult(BaseModel):
    student_id: str
    subject: str
    badge: str
    academic_year_label: Optional[str] = None


class SeatSplitItem(BaseModel):
    label: str = Field(..., min_length=1, max_length=80)  # e.g. "931-932 (A-M)" or "933/1, IE3"
    room: str = Field(..., min_length=1, max_length=32)  # a Classroom.room_code


class ExamPayload(BaseModel):
    subject: str = Field(..., min_length=1, max_length=200)
    exam_type: Literal["Exam", "Retake", "Colocviu"]
    target_scope: str = Field(..., min_length=1, max_length=32)
    start_time: datetime
    end_time: datetime
    primary_room: str = Field(..., min_length=1, max_length=32)
    seat_splits: List[SeatSplitItem] = Field(default_factory=list, max_length=20)
    seat_split_note: Optional[str] = Field(None, max_length=280)

    @field_validator("seat_split_note")
    @classmethod
    def _strip_note(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        return value.strip() or None


class ExamItem(BaseModel):
    id: str
    subject: str
    exam_type: str
    target_scope: str
    start_time: datetime
    end_time: datetime
    primary_room: str
    building_name: Optional[str] = None
    seat_splits: List[SeatSplitItem]
    seat_split_note: Optional[str] = None
    created_at: datetime


class StudentExamItem(BaseModel):
    id: str
    subject: str
    exam_type: str
    target_scope: str
    start_time: datetime
    end_time: datetime
    primary_room: str
    building_name: Optional[str] = None
    seat_splits: List[SeatSplitItem]
    seat_split_note: Optional[str] = None
    resolved_room_for_me: Optional[str] = None  # from the best-matching split, else None
    is_pinned_retake: bool = False
    seconds_until_start: int


class StudentExamsResponse(BaseModel):
    exams: List[StudentExamItem]
    pinned_retake_subjects: List[str]


class RetakePinPayload(BaseModel):
    subject: str = Field(..., min_length=1, max_length=200)


class RetakePinsResponse(BaseModel):
    pinned_retake_subjects: List[str]


class OfficeHourRulePayload(BaseModel):
    day_of_week: int = Field(..., ge=0, le=6)  # 0=Monday .. 6=Sunday
    start_time_local: str = Field(..., min_length=4, max_length=5)  # "HH:MM", campus local
    end_time_local: str = Field(..., min_length=4, max_length=5)
    location_type: Literal["in_person", "online"]
    room: Optional[str] = Field(None, max_length=32)  # a Classroom.room_code for in_person
    meeting_url: Optional[str] = Field(None, max_length=500)  # the link for online
    notes: Optional[str] = Field(None, max_length=200)

    @model_validator(mode="after")
    def _check_block(self):
        validate_window(self.start_time_local, self.end_time_local)
        if self.location_type == "in_person" and not (self.room or "").strip():
            raise ValueError("An in-person block needs a room")
        if self.location_type == "online" and not (self.meeting_url or "").strip().startswith(("https://", "http://")):
            raise ValueError("An online block needs a meeting link that starts with https:// or http://")
        return self


class OfficeHourRuleItem(BaseModel):
    id: str
    teacher_id: str
    day_of_week: int
    start_time_local: str
    end_time_local: str
    location_type: str
    room: Optional[str] = None
    building_name: Optional[str] = None
    meeting_url: Optional[str] = None
    notes: Optional[str] = None
    is_active: bool


class OfficeHourTeacherItem(BaseModel):
    teacher_id: str
    teacher_name: str
    rules: List[OfficeHourRuleItem]


class OfficeHourSlotItem(BaseModel):
    rule_id: str
    slot_start: datetime
    slot_end: datetime
    location_type: str
    location_detail: str
    is_booked: bool
    booked_by_me: bool


class OfficeHourBookingPayload(BaseModel):
    rule_id: str = Field(..., min_length=1, max_length=64)
    slot_start: datetime
    agenda_note: str = Field(..., max_length=400)

    @field_validator("agenda_note")
    @classmethod
    def _check_agenda(cls, value: str) -> str:
        return clean_agenda(value)


class OfficeHourBookingItem(BaseModel):
    id: str
    rule_id: Optional[str] = None
    teacher_id: str
    teacher_name: str
    student_id: str
    student_name: str
    slot_start: datetime
    slot_end: datetime
    location_type: str
    location_detail: str
    agenda_note: str
    status: str
    cancelled_by: Optional[str] = None
    cancellation_reason: Optional[str] = None
    created_at: datetime


class OfficeHourCancelPayload(BaseModel):
    reason: Optional[str] = Field(None, max_length=280)


class CalendarTokenResponse(BaseModel):
    calendar_token: str
    feed_url: str
    webcal_url: str
