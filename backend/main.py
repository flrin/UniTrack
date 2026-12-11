import asyncio
import contextlib
import logging
import os
import re
import secrets
import uuid
from contextlib import asynccontextmanager
from datetime import date, datetime, timedelta, timezone
from collections import defaultdict
from typing import Dict, List, Literal, Optional, Set, Tuple
from urllib.parse import urlencode

import httpx
from fastapi import Depends, File, FastAPI, HTTPException, Header, Query, Request, UploadFile, WebSocket
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, Response
from pydantic import BaseModel
from sqlalchemy import and_, func, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

import entra_auth
import session_tokens
from commute import build_commute_legs
from database import Base, SessionLocal, engine, get_db
from bonus_points import normalize_class_type, rollup_by_subject, round_points, subject_key, unique_subjects
from lab_matrix import (
    ensure_default_milestones,
    list_milestones,
    matrix_total,
    recalculate_milestone,
    record_milestone_grade,
)
from lab_queue import (
    ACTIVE_STATUSES,
    RECENT_DONE_LIMIT,
    RECENT_SAMPLE_LIMIT,
    VISIT_CHECKIN_WINDOW_MINUTES,
    average_grading_seconds,
    estimate_wait_minutes,
    grading_duration_seconds,
    is_within_presence_window,
    next_position_order,
    remaining_current_seconds,
)
from schemas import (
    LabQueueSnapshot,
    PollCreatePayload,
    PollExtendPayload,
    PollItem,
    PollMyResponse,
    PollOptionItem,
    PollResultRow,
    PollResultsResponse,
    PollRespondPayload,
    QueueGradePayload,
    QueueJoinPayload,
    QueueTicketItem,
    ElectiveCourseInsights,
    ElectiveEligibilityItem,
    ExamItem,
    ExamPayload,
    RetakePinPayload,
    RetakePinsResponse,
    SeatSplitItem,
    StudentExamItem,
    StudentExamsResponse,
    ElectiveReviewItem,
    ElectiveReviewPayload,
    ElectiveVerifyPayload,
    ElectiveVerifyResult,
    PublicElectiveReviewItem,
    QAArchiveDay,
    QACreatePayload,
    QAModerationPayload,
    QAQuestionItem,
    QuizEntryItem,
    VisitingCheckinResult,
    VisitingLabItem,
)
from polls import (
    REOPEN_WINDOW_SECONDS,
    compute_expires_at,
    is_expired,
    option_counts,
    percentage,
    score_quiz,
    voter_hash,
)
from qa import voter_digest, wall_sort_key
from office_hours import (
    SLOT_MINUTES,
    build_booking_ics,
    location_detail,
    parse_local_time,
    slot_end,
    slot_starts_for_day,
    upcoming_slot_starts,
    validate_window,
)
from models import OfficeHourBooking, OfficeHourRule
from schemas import (
    CalendarTokenResponse,
    OfficeHourBookingItem,
    OfficeHourBookingPayload,
    OfficeHourCancelPayload,
    OfficeHourRuleItem,
    OfficeHourRulePayload,
    OfficeHourSlotItem,
    OfficeHourTeacherItem,
)
from utils import get_campus_timezone
from calendar_feed import CalendarEvent, build_calendar
from exams import (
    OPTIONAL_SCOPE,
    RETAKE_POOL,
    is_valid_scope,
    resolve_seat,
    seconds_until,
)
from electives import (
    BADGE_ATTENDANCE,
    BADGE_TEACHER,
    METHOD_ATTENDANCE,
    METHOD_TEACHER,
    average_rating,
    badge_for_method,
    common_exam_formats,
    min_attendance,
    recommend_percent,
)
from models import (
    AttendanceRecord,
    CompletedElective,
    ElectiveReview,
    ExamSession,
    StudentPinnedRetake,
    BonusPointEntry,
    Classroom,
    ClassSession,
    CourseResource,
    FacultyAnnouncement,
    LabCheckpointGrade,
    LabMilestoneDefinition,
    LabQueueTicket,
    LivePoll,
    LivePollOption,
    QAQuestion,
    QAUpvoteDigest,
    QuizResponse,
    SessionBroadcast,
    StoredFile,
    TeamsChannel,
    User,
    UserAnnouncementRead,
)
from signed_urls import make_download_token, verify_download_token
from storage import delete_stored_file, file_path, is_inline, save_upload
from broadcasts import (
    BROADCAST_HISTORY_DAYS,
    active_overrides,
    apply_overrides_to_busy_slots,
    effective_signature,
    effective_state,
    effective_times,
)
from session_groups import canonical_session_id, get_sibling_session_ids
from ws_manager import (
    FORBIDDEN_CODE,
    UNAUTHORIZED_CODE,
    answer_control_frames,
    make_envelope,
    read_auth_token,
    reject,
    ws_manager,
)
from room_availability import compute_availability, format_minute_of_day, load_busy_slots
from schemas import (
    STUDENT_RESOURCE_TYPES,
    AnnouncementItem,
    BroadcastCreatePayload,
    BroadcastDeleteResult,
    BroadcastItem,
    CheckInPayload,
    ClassroomItem,
    CommuteLegItem,
    CourseResourceCreatePayload,
    CourseResourceItem,
    CourseResourceVerifyPayload,
    DownloadTokenResponse,
    FreeRoomItem,
    NewsCategory,
    ResourceDeleteResult,
    BonusPointAwardPayload,
    BonusPointLogItem,
    BonusPointResult,
    BonusPointSummaryItem,
    LabCheckpointGradeItem,
    LabGradePayload,
    LabGradeResult,
    LabMatrixResponse,
    LabMatrixRow,
    LabMilestoneItem,
    LabMilestonesPayload,
    LabMilestonesUpdateResult,
    StudentLabMilestoneItem,
    StudentLabProgressItem,
    ResourceType,
    StoredFileItem,
    SubjectActivitySummary,
    NewsFeedResponse,
    NewsReadResult,
    NewsRefreshResult,
    RosterStudentItem,
    StudentConfigPayload,
    StudentScheduleItem,
    TeacherClassItem,
    TeacherOverridePayload,
    TeacherTeamsUpsertPayload,
    TeamsChannelSummary,
)
from news_scraper import NewsSourceError, refresh_faculty_news
from scraper import (
    ensure_year_code_loaded,
    get_semester_weeks,
    get_teaching_week_for_date,
    refresh_schedule,
    seed_database,
    sync_classrooms_and_occupancy,
)

from utils import (
    SPEC_MAP,
    calculate_distance,
    campus_day_window_utc,
    ensure_utc,
    get_campus_timezone,
    parse_group_components,
    resolve_academic_year,
    resolve_semester,
    resolve_year_specialization,
    to_campus_time,
)

Base.metadata.create_all(bind=engine)


def _add_missing_columns() -> None:
    """create_all only creates new tables. Adds the columns features 09 and 15 added to existing tables."""
    from sqlalchemy import inspect as sa_inspect, text

    columns = {column["name"] for column in sa_inspect(engine).get_columns("attendance_records")}
    if "is_makeup_visit" not in columns:
        with engine.begin() as connection:
            connection.execute(
                text("ALTER TABLE attendance_records ADD COLUMN is_makeup_visit BOOLEAN NOT NULL DEFAULT FALSE")
            )

    user_columns = {column["name"] for column in sa_inspect(engine).get_columns("users")}
    if "calendar_token" not in user_columns:
        with engine.begin() as connection:
            connection.execute(text("ALTER TABLE users ADD COLUMN calendar_token VARCHAR"))
    # Idempotent. Gives existing databases the unique index that unique=True creates on new ones.
    with engine.begin() as connection:
        connection.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS ix_users_calendar_token ON users (calendar_token)"))
    if "entra_oid" not in user_columns:
        with engine.begin() as connection:
            connection.execute(text("ALTER TABLE users ADD COLUMN entra_oid VARCHAR"))
    with engine.begin() as connection:
        connection.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS ix_users_entra_oid ON users (entra_oid)"))
    if "token_version" not in user_columns:
        with engine.begin() as connection:
            connection.execute(text("ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0"))


_add_missing_columns()

logger = logging.getLogger(__name__)


def _news_refresh_minutes() -> int:
    """NEWS_REFRESH_MINUTES: background refresh interval for faculty news. 0 disables it."""
    raw = os.getenv("NEWS_REFRESH_MINUTES", "120").strip()
    try:
        return max(0, int(raw))
    except ValueError:
        return 120


def _run_news_refresh_once() -> None:
    db = SessionLocal()
    try:
        refresh_faculty_news(db)
    except NewsSourceError as exc:
        logger.warning("Scheduled faculty news refresh skipped: %s", exc)
    except Exception:
        logger.exception("Scheduled faculty news refresh failed")
    finally:
        db.close()


async def _news_refresh_loop(interval_seconds: float) -> None:
    while True:
        # Runs in a worker thread so blocking HTTP and SQLite calls never stall the event loop.
        await asyncio.to_thread(_run_news_refresh_once)
        await asyncio.sleep(interval_seconds)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    minutes = _news_refresh_minutes()
    task = asyncio.create_task(_news_refresh_loop(minutes * 60)) if minutes > 0 else None
    try:
        yield
    finally:
        if task is not None:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task


app = FastAPI(title="UniTrack API", version="0.1.0", lifespan=lifespan)

# Web dev origins, plus the Capacitor WebView origins (iOS, Android). Extra origins come from
# UNITRACK_CORS_ORIGINS, a comma-separated list, for example a staging web host.
_DEFAULT_CORS_ORIGINS = [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "capacitor://localhost",
    "https://localhost",
]
_EXTRA_CORS_ORIGINS = [origin.strip() for origin in os.getenv("UNITRACK_CORS_ORIGINS", "").split(",") if origin.strip()]

app.add_middleware(
    CORSMiddleware,
    allow_origins=list(dict.fromkeys(_DEFAULT_CORS_ORIGINS + _EXTRA_CORS_ORIGINS)),
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ---------------------------------------------------------------------------
# Auth
# ---------------------------------------------------------------------------

def _session_user(db: Session, token: str) -> Optional[User]:
    """The user a session token belongs to, or None if it is forged, expired, logged out, or unknown."""
    claims = session_tokens.verify_session(token)
    if claims is None:
        return None
    user: Optional[User] = db.get(User, claims["sub"])
    if user is None or claims["ver"] != user.token_version:
        return None
    return user


def get_current_user_id(
    authorization: Optional[str] = Header(None),
    db: Session = Depends(get_db),
) -> str:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Missing or invalid Authorization header")
    token = authorization.removeprefix("Bearer ").strip()
    claims = session_tokens.verify_session(token) if token else None
    if claims is None:
        raise HTTPException(status_code=401, detail="Sign in again")
    user: Optional[User] = db.get(User, claims["sub"])
    if user is not None and claims["ver"] != user.token_version:
        raise HTTPException(status_code=401, detail="Sign in again")
    # An unknown user id passes here so each route answers with its own 404, as before.
    return claims["sub"]


def get_current_teacher(
    user_id: str = Depends(get_current_user_id),
    db: Session = Depends(get_db),
) -> User:
    user: Optional[User] = db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail=f"User '{user_id}' not found")
    if user.role != "teacher":
        raise HTTPException(status_code=403, detail="Only teachers can access this resource")
    return user


def get_current_student(
    user_id: str = Depends(get_current_user_id),
    db: Session = Depends(get_db),
) -> User:
    user: Optional[User] = db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail=f"User '{user_id}' not found")
    if user.role != "student":
        raise HTTPException(status_code=403, detail="Only students can access this resource")
    return user


# --- Microsoft Entra ID sign-in (see entra_auth.py). The browser goes API -> Microsoft -> API -> frontend.
# The frontend gets its result in the URL fragment, which the browser never sends to a server.


class EntraLinkPayload(BaseModel):
    link: str
    user_id: str


def _login_redirect(return_url: str, fragment: Dict[str, str]) -> RedirectResponse:
    return RedirectResponse(f"{return_url}#{urlencode(fragment)}", status_code=302)


@app.get("/api/auth/entra/login")
def entra_login(return_url: str = Query(..., alias="return")):
    try:
        url = entra_auth.begin_login(entra_auth.load_config(), return_url)
    except entra_auth.EntraNotConfigured as exc:
        raise HTTPException(status_code=503, detail=str(exc))
    except entra_auth.EntraError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return RedirectResponse(url, status_code=302)


@app.get("/api/auth/entra/callback")
def entra_callback(
    code: Optional[str] = Query(None),
    state: Optional[str] = Query(None),
    error: Optional[str] = Query(None),
    db: Session = Depends(get_db),
):
    state_claims = entra_auth.read_state(state) if state else None
    if state_claims is None:
        raise HTTPException(status_code=400, detail="The sign-in link expired. Start again from the login page.")
    return_url = state_claims["ret"]
    try:
        if error or not code:
            raise entra_auth.EntraError("Microsoft sign-in was cancelled")
        identity, return_url = entra_auth.complete_login(entra_auth.load_config(), code, state)
        user: Optional[User] = db.execute(select(User).where(User.entra_oid == identity.oid)).scalar_one_or_none()
        if user is None:
            # First sign-in with this Microsoft account: the user pastes their login ID to link it.
            return _login_redirect(
                return_url,
                {"link": entra_auth.make_link_token(identity), "role": identity.role},
            )
        if user.role != identity.role:
            raise entra_auth.EntraError("This account has a different role. Contact your administrator.")
        return _login_redirect(
            return_url,
            {"session": session_tokens.issue_session(user.id, user.token_version), "role": user.role},
        )
    except entra_auth.EntraError as exc:
        return _login_redirect(return_url, {"error": str(exc)})


@app.post("/api/auth/entra/link")
def entra_link(payload: EntraLinkPayload, db: Session = Depends(get_db)):
    claims = entra_auth.read_link_token(payload.link)
    if claims is None:
        raise HTTPException(status_code=401, detail="The sign-in link expired. Sign in with Microsoft again.")
    user_id = payload.user_id.strip()
    user: Optional[User] = db.get(User, user_id) if user_id else None
    if user is None or user.role != claims["role"]:
        raise HTTPException(status_code=404, detail="No matching account for this sign-in")
    try:
        result = db.execute(
            update(User)
            .where(User.id == user.id, User.entra_oid.is_(None))
            .values(entra_oid=claims["oid"])
        )
        if result.rowcount != 1:
            db.rollback()
            raise HTTPException(status_code=409, detail="This account is already linked to a Microsoft account")
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="This Microsoft account is already linked to another account")
    db.refresh(user)
    return {"token": session_tokens.issue_session(user.id, user.token_version), "role": user.role}


@app.post("/api/auth/logout")
def logout(user_id: str = Depends(get_current_user_id), db: Session = Depends(get_db)):
    """Ends every session for this user: bumps token_version, so tokens issued before now stop working."""
    user: Optional[User] = db.get(User, user_id)
    if user is not None:
        user.token_version += 1
        db.commit()
    return {"ok": True}


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _is_student_in_group(student_group: str, session_group: str) -> bool:
    if not student_group or not session_group:
        return False
    sg = student_group.strip()
    cg = session_group.strip()
    if sg.lower() == cg.lower():
        return True
    try:
        c = parse_group_components(sg)
    except Exception:
        return False
    if "/" in sg:
        return cg in (c["semi_group"], c["base_group"], c["year_code"])
    else:
        return (
            cg == c["base_group"]
            or cg == c["year_code"]
            or cg.startswith(f"{c['base_group']}/")
        )


def _student_matches_session(student: User, session: ClassSession) -> bool:
    if student.role != "student" or not student.group:
        return False
    if session.is_optional:
        student_optionals = [opt.strip().lower() for opt in (student.optionals or [])]
        if session.subject.strip().lower() not in student_optionals:
            return False
        if session.required_group == "optional":
            return True
        return _is_student_in_group(student.group, session.required_group)
    else:
        return _is_student_in_group(student.group, session.required_group)


def _is_teacher_assigned_to_class(teacher: User, session: ClassSession) -> bool:
    if not session.teacher_name or not teacher.name:
        return False
    sn = session.teacher_name.strip().lower()
    tn = teacher.name.strip().lower()
    if sn == tn:
        return True
    cleaned_s = re.sub(r"\b(prof|conf|lect|asist|dr|drd)\b\.?", "", sn, flags=re.IGNORECASE)
    cleaned_t = re.sub(r"\b(prof|conf|lect|asist|dr|drd)\b\.?", "", tn, flags=re.IGNORECASE)
    s_tokens = {tok.lower() for tok in re.findall(r"\w+", cleaned_s) if len(tok) > 1}
    t_tokens = {tok.lower() for tok in re.findall(r"\w+", cleaned_t) if len(tok) > 1}
    if not t_tokens or not s_tokens:
        return False
    return t_tokens.issubset(s_tokens) or s_tokens.issubset(t_tokens)


def _group_filter_for(group: str):
    """Build SQLAlchemy filter matching a group's semi-group, base group, and year code."""
    c = parse_group_components(group)
    if "/" in group:
        return or_(
            ClassSession.required_group == c["semi_group"],
            ClassSession.required_group == c["base_group"],
            ClassSession.required_group == c["year_code"],
        )
    return or_(
        ClassSession.required_group == c["base_group"],
        ClassSession.required_group.like(f"{c['base_group']}/%"),
        ClassSession.required_group == c["year_code"],
    )


def fmt_time(dt: datetime) -> str:
    """Format a datetime in campus local time as '10:00 AM' (no leading zero)."""
    local_dt = to_campus_time(dt)
    return local_dt.strftime("%I:%M %p").lstrip("0") or "12:00 AM"


def _student_sessions_query(db: Session, user: User):
    """Query of every ClassSession in a student's configured schedule (mandatory + chosen electives)."""
    optionals: List[str] = user.optionals or []
    group_filter = _group_filter_for(user.group)
    mandatory_filter = (ClassSession.is_optional == False) & group_filter
    if optionals:
        elective_scope = or_(group_filter, ClassSession.required_group == "optional")
        elective_filter = (
            (ClassSession.is_optional == True)
            & ClassSession.subject.in_(optionals)
            & elective_scope
        )
        combined_filter = or_(mandatory_filter, elective_filter)
    else:
        combined_filter = mandatory_filter
    return db.query(ClassSession).filter(combined_filter)


# ---------------------------------------------------------------------------
# Teams channel resolution (Feature 01)
# ---------------------------------------------------------------------------

def _teams_summary(channel: Optional[TeamsChannel]) -> Optional[TeamsChannelSummary]:
    if channel is None:
        return None
    return TeamsChannelSummary(
        id=channel.id,
        subject=channel.subject,
        class_type=channel.class_type or None,
        required_group=channel.required_group or None,
        team_code=channel.team_code,
        channel_url=channel.channel_url,
        note=channel.note,
    )


def _teams_candidates(db: Session, subject: str, cache: Optional[dict]) -> List[TeamsChannel]:
    key = subject.strip().lower()
    if cache is not None and key in cache:
        return cache[key]
    rows = db.query(TeamsChannel).filter(func.lower(TeamsChannel.subject) == key).all()
    if cache is not None:
        cache[key] = rows
    return rows


def _resolve_teams_for_session(
    db: Session, session: ClassSession, cache: Optional[dict] = None
) -> Optional[TeamsChannel]:
    """Return the most specific Teams channel for a session, or None.

    Teacher identity is checked first whenever the session names its teacher, so one
    teacher's override never shadows another teacher's group of the same subject.
    Specificity (after that filter): exact class type + group, then group override,
    then class-type default, then course-wide default.
    """
    candidates = _teams_candidates(db, session.subject, cache)
    if not candidates:
        return None

    if session.teacher_name:
        teacher_cache: Dict[str, Optional[User]] = {}

        def teacher_matches(row: TeamsChannel) -> bool:
            if row.teacher_id not in teacher_cache:
                teacher_cache[row.teacher_id] = db.get(User, row.teacher_id)
            teacher = teacher_cache[row.teacher_id]
            return teacher is not None and _is_teacher_assigned_to_class(teacher, session)

        candidates = [row for row in candidates if teacher_matches(row)]
        if not candidates:
            return None

    session_ct = (session.class_type or "").strip().lower()
    session_rg = (session.required_group or "").strip().lower()
    specificity_levels = (
        lambda r: r.class_type.lower() == session_ct and r.required_group.lower() == session_rg,
        lambda r: r.class_type == "" and r.required_group.lower() == session_rg,
        lambda r: r.class_type.lower() == session_ct and r.required_group == "",
        lambda r: r.class_type == "" and r.required_group == "",
    )
    for matches in specificity_levels:
        hits = [row for row in candidates if matches(row)]
        if hits:
            # Deterministic tie-break when two teachers match at the same level.
            return sorted(hits, key=lambda row: row.id)[0]
    return None


# ---------------------------------------------------------------------------
# Health check
# ---------------------------------------------------------------------------

@app.get("/")
def read_root():
    return {"message": "Hello from FastAPI"}


@app.get("/health")
def health():
    return {"status": "ok"}


# ---------------------------------------------------------------------------
# Ingestion (Developer 1)
# ---------------------------------------------------------------------------

@app.post("/api/seed")
def trigger_seed(db: Session = Depends(get_db)):
    """Trigger the scraper and database seeding pipeline on demand."""
    result = seed_database(db=db)
    return result


@app.post("/api/schedule/refresh")
def trigger_refresh_schedule(db: Session = Depends(get_db)):
    """Refresh the schedule without destroying attendance data."""
    result = refresh_schedule(db=db, sync_room_occupancy=True)
    return result


# ---------------------------------------------------------------------------
# Student endpoints (Developer 2)
# ---------------------------------------------------------------------------

@app.get("/api/student/optionals", response_model=List[str])
def get_optional_courses(
    group: Optional[str] = Query(None),
    db: Session = Depends(get_db),
):
    """Return distinct optional course names available for selection."""
    trimmed_group = group.strip() if group else ""
    if trimmed_group:
        ensure_year_code_loaded(db, trimmed_group)

    query = db.query(ClassSession.subject).filter(ClassSession.is_optional == True)
    if trimmed_group:
        query = query.filter(
            or_(_group_filter_for(trimmed_group), ClassSession.required_group == "optional")
        )
    rows = query.distinct().order_by(ClassSession.subject).all()
    return [row[0] for row in rows]


@app.put("/api/student/config")
def update_student_config(
    payload: StudentConfigPayload,
    db: Session = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    """Save the student's subgroup and chosen electives."""
    user: Optional[User] = db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail=f"User '{user_id}' not found")
    if user.role != "student":
        raise HTTPException(status_code=403, detail="Only students can update their configuration")

    user.group = payload.group
    user.optionals = payload.optionals
    db.add(user)
    db.commit()
    db.refresh(user)
    ensure_year_code_loaded(db, payload.group)
    return {"message": "Configuration saved"}


@app.get("/api/student/schedule", response_model=List[StudentScheduleItem])
def get_student_schedule(
    target_date: Optional[date] = Query(None, alias="date"),
    days: Optional[int] = Query(None, ge=1, le=365),
    db: Session = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    """Return the personalised class list for the authenticated student."""
    user: Optional[User] = db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail=f"User '{user_id}' not found")
    if not user.group:
        return []

    ensure_year_code_loaded(db, user.group)

    query = _student_sessions_query(db, user)
    if target_date is not None or days is not None:
        anchor = target_date or datetime.now(get_campus_timezone()).date()
        window_start, window_end = campus_day_window_utc(anchor, days=days if days is not None else 1)
        query = query.filter(
            ClassSession.start_time >= window_start,
            ClassSession.start_time < window_end,
        )

    sessions: List[ClassSession] = query.order_by(ClassSession.start_time).all()

    result: List[StudentScheduleItem] = []
    for session in sessions:
        record: Optional[AttendanceRecord] = (
            db.query(AttendanceRecord)
            .filter(
                AttendanceRecord.user_id == user_id,
                AttendanceRecord.class_session_id == session.id,
                AttendanceRecord.is_makeup_visit.is_(False),
            )
            .first()
        )
        start_time = ensure_utc(session.start_time)
        end_time = ensure_utc(session.end_time)
        state = effective_state(db, session)
        effective_start, effective_end = effective_times(session, state)
        class_type = (
            session.class_type.strip()
            if session.class_type and session.class_type.strip()
            else None
        )
        result.append(
            StudentScheduleItem(
                class_id=session.id,
                subject=session.subject,
                time=f"{fmt_time(start_time)} - {fmt_time(end_time)}",
                building_name=state.building_name,
                room=state.room,
                scheduled_room=(session.room or "").strip() or None,
                class_type=class_type,
                target_lat=state.target_lat,
                target_lng=state.target_lng,
                start_time=start_time,
                end_time=end_time,
                status=record.status if record else "Pending",
                effective_start_time=effective_start,
                effective_end_time=effective_end,
                delay_minutes=state.delay_minutes,
                is_cancelled=state.is_cancelled,
                latest_broadcast=_broadcast_item(db, state.latest_broadcast, session),
            )
        )

    teams_cache: Dict[str, List[TeamsChannel]] = {}
    for item, session in zip(result, sessions):
        item.teams = _teams_summary(_resolve_teams_for_session(db, session, teams_cache))
    return result


class BackgroundLocationCoords(BaseModel):
    latitude: float
    longitude: float


class BackgroundCheckInPayload(BaseModel):
    """The location body the native background-location plugin posts (its `coords` shape)."""

    class_id: str
    coords: BackgroundLocationCoords


@app.post("/api/student/background-checkin")
def student_background_checkin(
    payload: BackgroundCheckInPayload,
    db: Session = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    """Background heartbeat from the native app, while the phone is locked. Same rules as /api/student/checkin."""
    return student_checkin(
        CheckInPayload(
            class_id=payload.class_id,
            user_lat=payload.coords.latitude,
            user_lng=payload.coords.longitude,
        ),
        db=db,
        user_id=user_id,
    )


@app.post("/api/student/checkin")
def student_checkin(
    payload: CheckInPayload,
    db: Session = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    """Process a 60-second GPS heartbeat and upsert the attendance record."""
    user: Optional[User] = db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail=f"User '{user_id}' not found")

    session: Optional[ClassSession] = db.get(ClassSession, payload.class_id)
    if session is None:
        raise HTTPException(status_code=404, detail=f"ClassSession '{payload.class_id}' not found")

    state = effective_state(db, session)
    if state.is_cancelled:
        raise HTTPException(status_code=409, detail="This class has been cancelled")

    distance_m = calculate_distance(
        payload.user_lat, payload.user_lng,
        state.target_lat, state.target_lng,
    )
    new_status = "Present" if distance_m <= (session.radius_meters or 100.0) else "Left Early"
    now = datetime.now(tz=timezone.utc)

    record: Optional[AttendanceRecord] = (
        db.query(AttendanceRecord)
        .filter(
            AttendanceRecord.user_id == user_id,
            AttendanceRecord.class_session_id == payload.class_id,
        )
        .first()
    )

    if record is None:
        record = AttendanceRecord(
            id=str(uuid.uuid4()),
            user_id=user_id,
            class_session_id=payload.class_id,
            status=new_status,
            check_in_time=now,
            last_seen_at=now,
            override=False,
        )
        db.add(record)
    else:
        record.last_seen_at = now
        if not record.override:
            record.status = new_status
        db.add(record)

    db.commit()
    db.refresh(record)
    return {"status": record.status, "distance_meters": round(distance_m, 2)}


# ---------------------------------------------------------------------------
# Teacher endpoints (Developer 3)
# ---------------------------------------------------------------------------

@app.get("/api/teacher/classes", response_model=List[TeacherClassItem])
def get_teacher_classes(
    target_date: Optional[date] = Query(None, alias="date"),
    days: Optional[int] = Query(None, ge=1, le=365),
    db: Session = Depends(get_db),
    teacher: User = Depends(get_current_teacher),
):
    """Return the list of classes assigned to the authenticated teacher."""
    query = db.query(ClassSession).filter(ClassSession.teacher_name.isnot(None))

    if target_date is not None or days is not None:
        anchor = target_date or datetime.now(get_campus_timezone()).date()
        window_start, window_end = campus_day_window_utc(
            anchor, days=days if days is not None else 1
        )
        query = query.filter(
            ClassSession.start_time >= window_start,
            ClassSession.start_time < window_end,
        )

    all_candidate_sessions: List[ClassSession] = query.order_by(
        ClassSession.start_time
    ).all()

    assigned_sessions = [
        s for s in all_candidate_sessions
        if _is_teacher_assigned_to_class(teacher, s)
    ]

    result: List[TeacherClassItem] = []
    seen_course_keys = set()

    for session in assigned_sessions:
        start_time = ensure_utc(session.start_time)
        end_time = ensure_utc(session.end_time)
        room = session.room.strip() if session.room and session.room.strip() else None
        class_type = (
            session.class_type.strip()
            if session.class_type and session.class_type.strip()
            else None
        )
        is_course = bool(class_type and class_type.lower() in ("curs", "course", "lecture"))

        if is_course:
            course_key = (
                session.subject.strip().lower(),
                start_time,
                end_time,
                (room or "").lower(),
            )
            if course_key in seen_course_keys:
                continue
            seen_course_keys.add(course_key)

            matching_sessions = [
                s for s in assigned_sessions
                if bool(s.class_type and s.class_type.strip().lower() in ("curs", "course", "lecture"))
                and (
                    s.subject.strip().lower(),
                    ensure_utc(s.start_time),
                    ensure_utc(s.end_time),
                    (s.room or "").strip().lower(),
                ) == course_key
            ]

            year_codes = sorted(
                list(
                    {
                        resolve_year_specialization(s.required_group)
                        for s in matching_sessions
                        if s.required_group
                    }
                )
            )
            year_label = ", ".join(year_codes) if year_codes else session.required_group

            result.append(
                TeacherClassItem(
                    class_id=session.id,
                    id=session.id,
                    subject=session.subject,
                    group=year_label,
                    required_group=year_label,
                    time=f"{fmt_time(start_time)} - {fmt_time(end_time)}",
                    building_name=session.building_name,
                    room=room,
                    class_type=class_type,
                    is_optional=bool(session.is_optional),
                    start_time=start_time,
                    end_time=end_time,
                )
            )
        else:
            result.append(
                TeacherClassItem(
                    class_id=session.id,
                    id=session.id,
                    subject=session.subject,
                    group=session.required_group,
                    required_group=session.required_group,
                    time=f"{fmt_time(start_time)} - {fmt_time(end_time)}",
                    building_name=session.building_name,
                    room=room,
                    class_type=class_type,
                    is_optional=bool(session.is_optional),
                    start_time=start_time,
                    end_time=end_time,
                )
            )

    session_by_id = {s.id: s for s in assigned_sessions}
    teams_cache: Dict[str, List[TeamsChannel]] = {}
    for item in result:
        session = session_by_id[item.class_id]
        item.teams = _teams_summary(_resolve_teams_for_session(db, session, teams_cache))
        state = effective_state(db, session)
        effective_start, effective_end = effective_times(session, state)
        item.room = state.room
        item.scheduled_room = (session.room or "").strip() or None
        item.building_name = state.building_name
        item.effective_start_time = effective_start
        item.effective_end_time = effective_end
        item.delay_minutes = state.delay_minutes
        item.is_cancelled = state.is_cancelled
        item.latest_broadcast = _broadcast_item(db, state.latest_broadcast, session)
    return result


def _roster_scope(db: Session, teacher: User, session: ClassSession) -> Tuple[List[ClassSession], bool]:
    """Sessions whose students make up this class roster, and whether it is a consolidated lecture."""
    is_course = bool(
        session.class_type and session.class_type.strip().lower() in ("curs", "course", "lecture")
    )
    if not is_course:
        return [session], False

    start_utc = ensure_utc(session.start_time)
    room_norm = (session.room or "").strip().lower()
    candidates = (
        db.query(ClassSession)
        .filter(
            ClassSession.subject == session.subject,
            ClassSession.start_time >= start_utc - timedelta(minutes=1),
            ClassSession.start_time <= start_utc + timedelta(minutes=1),
        )
        .all()
    )
    sibling_sessions = [
        s for s in candidates
        if bool(s.class_type and s.class_type.strip().lower() in ("curs", "course", "lecture"))
        and (s.room or "").strip().lower() == room_norm
        and _is_teacher_assigned_to_class(teacher, s)
    ]
    return (sibling_sessions or [session]), True


def _student_in_roster_scope(
    student: User,
    session: ClassSession,
    sibling_sessions: List[ClassSession],
    is_course: bool,
) -> bool:
    if student.role != "student" or not student.group:
        return False
    if not is_course:
        return _student_matches_session(student, session)
    for s in sibling_sessions:
        if _student_matches_session(student, s):
            return True
    year_codes = {
        resolve_year_specialization(s.required_group)
        for s in sibling_sessions
        if s.required_group
    }
    if resolve_year_specialization(student.group) in year_codes:
        if session.is_optional:
            student_optionals = [o.strip().lower() for o in (student.optionals or [])]
            return session.subject.strip().lower() in student_optionals
        return True
    return False


def _bonus_totals_for_roster(
    db: Session, session: ClassSession, student_ids: List[str]
) -> Tuple[Dict[str, float], Dict[str, float]]:
    """Per student: points awarded in this class session, and points for this subject over the semester."""
    if not student_ids:
        return {}, {}
    canonical = canonical_session_id(db, session)
    wanted = subject_key(session.subject)
    rows = (
        db.query(BonusPointEntry)
        .filter(BonusPointEntry.student_id.in_(student_ids), BonusPointEntry.is_voided.is_(False))
        .all()
    )
    in_session: Dict[str, float] = defaultdict(float)
    in_subject: Dict[str, float] = defaultdict(float)
    for entry in rows:
        if subject_key(entry.subject) != wanted:
            continue
        in_subject[entry.student_id] += entry.points
        if entry.class_session_id == canonical:
            in_session[entry.student_id] += entry.points
    return (
        {sid: round_points(value) for sid, value in in_session.items()},
        {sid: round_points(value) for sid, value in in_subject.items()},
    )


@app.get("/api/teacher/roster/{class_id}", response_model=List[RosterStudentItem])
def get_teacher_roster(
    class_id: str,
    db: Session = Depends(get_db),
    teacher: User = Depends(get_current_teacher),
):
    """Return the roster of students enrolled in the specified class with real-time attendance status."""
    session: Optional[ClassSession] = db.get(ClassSession, class_id)
    if session is None:
        raise HTTPException(status_code=404, detail=f"ClassSession '{class_id}' not found")

    if not _is_teacher_assigned_to_class(teacher, session):
        raise HTTPException(
            status_code=403, detail="You are not authorized to access this class roster"
        )

    sibling_sessions, is_course = _roster_scope(db, teacher, session)
    lecture_session_ids = [s.id for s in sibling_sessions]

    all_students: List[User] = (
        db.query(User).filter(User.role == "student").all()
    )

    records: List[AttendanceRecord] = (
        db.query(AttendanceRecord)
        .filter(AttendanceRecord.class_session_id.in_(lecture_session_ids))
        .all()
    )
    records_by_user: Dict[str, AttendanceRecord] = {}
    for r in records:
        existing = records_by_user.get(r.user_id)
        if existing is None:
            records_by_user[r.user_id] = r
        else:
            if r.override and not existing.override:
                records_by_user[r.user_id] = r
            elif (r.last_seen_at or datetime.min) > (existing.last_seen_at or datetime.min):
                records_by_user[r.user_id] = r

    matching_students = [
        s for s in all_students
        if _student_in_roster_scope(s, session, sibling_sessions, is_course) or s.id in records_by_user
    ]
    matching_students.sort(key=lambda s: (s.name or "", s.id))
    session_totals, subject_totals = _bonus_totals_for_roster(
        db, session, [s.id for s in matching_students]
    )

    now = datetime.now(timezone.utc)
    result: List[RosterStudentItem] = []

    for student in matching_students:
        rec = records_by_user.get(student.id)
        if rec is None:
            result.append(
                RosterStudentItem(
                    id=student.id,
                    student_id=student.id,
                    user_id=student.id,
                    name=student.name,
                    group=student.group or "",
                    status="Pending",
                    override=False,
                    last_seen_seconds_ago=None,
                    session_bonus_points=session_totals.get(student.id, 0.0),
                    subject_activity_total=subject_totals.get(student.id, 0.0),
                )
            )
        else:
            override = bool(rec.override)
            last_seen_seconds_ago: Optional[int] = None
            if rec.last_seen_at is not None:
                last_seen_utc = ensure_utc(rec.last_seen_at)
                last_seen_seconds_ago = max(0, int((now - last_seen_utc).total_seconds()))

            if override:
                effective_status = rec.status or "Present"
            else:
                if rec.status == "Present":
                    if last_seen_seconds_ago is not None and last_seen_seconds_ago > 120:
                        effective_status = "Left Early"
                    else:
                        effective_status = "Present"
                else:
                    effective_status = rec.status or "Pending"

            result.append(
                RosterStudentItem(
                    id=student.id,
                    student_id=student.id,
                    user_id=student.id,
                    name=student.name,
                    group=student.group or "",
                    status=effective_status,
                    override=override,
                    last_seen_seconds_ago=last_seen_seconds_ago,
                    session_bonus_points=session_totals.get(student.id, 0.0),
                    subject_activity_total=subject_totals.get(student.id, 0.0),
                    is_visitor=bool(rec.is_makeup_visit),
                )
            )

    return result


@app.post("/api/teacher/override")
def teacher_override_attendance(
    payload: TeacherOverridePayload,
    db: Session = Depends(get_db),
    teacher: User = Depends(get_current_teacher),
):
    """Manually override a student's attendance status for a class session."""
    target_student_id = payload.student_id or payload.user_id
    if not target_student_id:
        raise HTTPException(
            status_code=422, detail="Missing student_id or user_id in payload"
        )

    student: Optional[User] = db.get(User, target_student_id)
    if student is None:
        raise HTTPException(
            status_code=404, detail=f"Student '{target_student_id}' not found"
        )
    if student.role != "student":
        raise HTTPException(status_code=400, detail="Target user is not a student")

    session: Optional[ClassSession] = db.get(ClassSession, payload.class_id)
    if session is None:
        raise HTTPException(
            status_code=404, detail=f"ClassSession '{payload.class_id}' not found"
        )

    if not _is_teacher_assigned_to_class(teacher, session):
        raise HTTPException(
            status_code=403,
            detail="You are not authorized to override attendance for this class",
        )

    override_status = payload.status or "Present"
    if override_status not in ("Present", "Left Early", "Pending"):
        raise HTTPException(
            status_code=422, detail=f"Invalid status '{override_status}'"
        )

    is_course = bool(
        session.class_type and session.class_type.strip().lower() in ("curs", "course", "lecture")
    )
    if is_course:
        start_utc = ensure_utc(session.start_time)
        room_norm = (session.room or "").strip().lower()
        candidates = (
            db.query(ClassSession)
            .filter(
                ClassSession.subject == session.subject,
                ClassSession.start_time >= start_utc - timedelta(minutes=1),
                ClassSession.start_time <= start_utc + timedelta(minutes=1),
            )
            .all()
        )
        sibling_sessions = [
            s for s in candidates
            if bool(s.class_type and s.class_type.strip().lower() in ("curs", "course", "lecture"))
            and (s.room or "").strip().lower() == room_norm
            and _is_teacher_assigned_to_class(teacher, s)
        ]
        lecture_session_ids = [s.id for s in sibling_sessions] if sibling_sessions else [session.id]
    else:
        lecture_session_ids = [session.id]

    now = datetime.now(timezone.utc)
    record: Optional[AttendanceRecord] = (
        db.query(AttendanceRecord)
        .filter(
            AttendanceRecord.user_id == target_student_id,
            AttendanceRecord.class_session_id.in_(lecture_session_ids),
        )
        .first()
    )

    if record is None:
        record = AttendanceRecord(
            id=str(uuid.uuid4()),
            user_id=target_student_id,
            class_session_id=payload.class_id,
            status=override_status,
            check_in_time=now,
            last_seen_at=now,
            override=True,
        )
        db.add(record)
    else:
        record.status = override_status
        record.override = True
        if record.check_in_time is None:
            record.check_in_time = now
        record.last_seen_at = now
        db.add(record)

    db.commit()
    db.refresh(record)
    return {"message": "Attendance overridden"}


# ---------------------------------------------------------------------------
# Teams channel configuration (Feature 01)
# ---------------------------------------------------------------------------

def _teacher_canonical_subject(db: Session, teacher: User, subject_key: str) -> Optional[str]:
    """Return the subject's canonical name if the teacher is assigned to any session of it."""
    sessions = (
        db.query(ClassSession)
        .filter(func.lower(ClassSession.subject) == subject_key, ClassSession.teacher_name.isnot(None))
        .all()
    )
    for session in sessions:
        if _is_teacher_assigned_to_class(teacher, session):
            return session.subject
    return None


def _teams_specificity_rank(channel: TeamsChannel) -> int:
    """0 = class type + group, 1 = group override, 2 = class-type default, 3 = course-wide."""
    if channel.class_type and channel.required_group:
        return 0
    if channel.required_group:
        return 1
    if channel.class_type:
        return 2
    return 3


@app.get("/api/teacher/teams", response_model=List[TeamsChannelSummary])
def list_teacher_teams(
    subject: Optional[str] = Query(None),
    db: Session = Depends(get_db),
    teacher: User = Depends(get_current_teacher),
):
    """Teams channels configured by this teacher, ordered by subject then specificity."""
    query = db.query(TeamsChannel).filter(TeamsChannel.teacher_id == teacher.id)
    if subject and subject.strip():
        query = query.filter(func.lower(TeamsChannel.subject) == subject.strip().lower())
    rows = sorted(
        query.all(),
        key=lambda row: (row.subject.lower(), _teams_specificity_rank(row), row.id),
    )
    return [_teams_summary(row) for row in rows]


@app.put("/api/teacher/teams", response_model=TeamsChannelSummary)
def upsert_teacher_teams(
    payload: TeacherTeamsUpsertPayload,
    db: Session = Depends(get_db),
    teacher: User = Depends(get_current_teacher),
):
    """Create or update the Teams channel for (subject, class type, group) of this teacher."""
    canonical_subject = _teacher_canonical_subject(db, teacher, payload.subject.lower())
    if canonical_subject is None:
        raise HTTPException(status_code=403, detail="You do not teach this subject")

    norm_class_type = payload.class_type or ""
    norm_required_group = payload.required_group or ""
    channel: Optional[TeamsChannel] = (
        db.query(TeamsChannel)
        .filter(
            TeamsChannel.teacher_id == teacher.id,
            TeamsChannel.subject == canonical_subject,
            TeamsChannel.class_type == norm_class_type,
            TeamsChannel.required_group == norm_required_group,
        )
        .first()
    )
    if channel is None:
        channel = TeamsChannel(
            id=str(uuid.uuid4()),
            teacher_id=teacher.id,
            subject=canonical_subject,
            class_type=norm_class_type,
            required_group=norm_required_group,
        )
        db.add(channel)

    channel.team_code = payload.team_code
    channel.channel_url = payload.channel_url
    channel.note = payload.note
    channel.updated_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(channel)
    return _teams_summary(channel)


@app.delete("/api/teacher/teams/{channel_id}")
def delete_teacher_teams(
    channel_id: str,
    db: Session = Depends(get_db),
    teacher: User = Depends(get_current_teacher),
):
    """Remove one of this teacher's Teams channels."""
    channel: Optional[TeamsChannel] = db.get(TeamsChannel, channel_id)
    if channel is None:
        raise HTTPException(status_code=404, detail=f"Teams channel '{channel_id}' not found")
    if channel.teacher_id != teacher.id:
        raise HTTPException(status_code=403, detail="You can only remove your own Teams channels")
    db.delete(channel)
    db.commit()
    return {"message": "Teams channel removed"}


@app.get("/api/student/teams", response_model=List[TeamsChannelSummary])
def list_student_teams(
    db: Session = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    """Resolved Teams channels across every subject in the student's configured schedule."""
    user: Optional[User] = db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail=f"User '{user_id}' not found")
    if not user.group:
        return []

    ensure_year_code_loaded(db, user.group)
    sessions: List[ClassSession] = _student_sessions_query(db, user).all()

    cache: Dict[str, List[TeamsChannel]] = {}
    resolved: Dict[str, TeamsChannelSummary] = {}
    for session in sessions:
        channel = _resolve_teams_for_session(db, session, cache)
        if channel is not None and channel.id not in resolved:
            resolved[channel.id] = _teams_summary(channel)
    return sorted(resolved.values(), key=lambda item: (item.subject.lower(), item.id))


# ---------------------------------------------------------------------------
# Feature 02: free classroom finder
# ---------------------------------------------------------------------------

def _parse_at_or_now(value: Optional[str]) -> datetime:
    """Parse the optional `at` query (ISO 8601; naive values are UTC) or use the server clock."""
    if not value:
        return datetime.now(timezone.utc)
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        raise HTTPException(status_code=400, detail="'at' must be an ISO 8601 timestamp")
    return ensure_utc(parsed)


def _free_room_rank(entry) -> int:
    """free_now before free_soon."""
    return 0 if entry[1].status == "free_now" else 1


@app.get("/api/rooms/free", response_model=List[FreeRoomItem])
def list_free_rooms(
    building: Optional[str] = Query(None, description="Exact building_group, e.g. 'FSEGA'"),
    include_soon: bool = Query(False),
    at: Optional[str] = Query(None),
    lat: Optional[float] = Query(None),
    lng: Optional[float] = Query(None),
    sort_by: Literal["duration", "distance"] = Query("duration"),
    db: Session = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    """Rooms free now (or at `at`) on the campus clock. Empty outside teaching weeks."""
    moment = to_campus_time(_parse_at_or_now(at))
    day = moment.date()
    teaching_week = get_teaching_week_for_date(day)
    semester = resolve_semester(None, today=day)
    if teaching_week is None or semester is None:
        return []
    academic_year = resolve_academic_year(None, today=day)
    now_minute = moment.hour * 60 + moment.minute
    busy_by_room = load_busy_slots(db, academic_year, semester, moment.weekday(), teaching_week)
    busy_by_room = apply_overrides_to_busy_slots(db, busy_by_room, day)

    query = db.query(Classroom).filter(Classroom.is_excluded.is_(False))
    if building:
        query = query.filter(Classroom.building_group == building)

    ranked = []
    for room in query.all():
        availability = compute_availability(busy_by_room.get(room.room_code, []), now_minute)
        if availability is None:
            continue
        if availability.status == "free_soon" and not include_soon:
            continue
        distance = (
            calculate_distance(lat, lng, room.target_lat, room.target_lng)
            if lat is not None and lng is not None
            else None
        )
        ranked.append((room, availability, distance))

    if sort_by == "distance":
        ranked.sort(
            key=lambda e: (
                _free_room_rank(e),
                e[2] is None,
                e[2] or 0.0,
                -e[1].window_minutes,
                e[0].room_code,
            )
        )
    else:
        ranked.sort(key=lambda e: (_free_room_rank(e), -e[1].window_minutes, e[0].room_code))

    return [
        FreeRoomItem(
            room_code=room.room_code,
            building_name=room.building_name,
            building_group=room.building_group,
            target_lat=room.target_lat,
            target_lng=room.target_lng,
            status=availability.status,
            status_label=availability.status_label,
            free_until_time=(
                format_minute_of_day(availability.free_until_minute)
                if availability.free_until_minute is not None
                else None
            ),
            free_for_minutes=availability.free_for_minutes,
            free_in_minutes=availability.free_in_minutes,
            distance_meters=round(distance, 1) if distance is not None else None,
            next_class_subject=availability.next_class_subject,
        )
        for room, availability, distance in ranked
    ]


@app.get("/api/rooms/all", response_model=List[ClassroomItem])
def list_all_rooms(
    db: Session = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    """Physical rooms for building and room pickers (virtual, catedra and online entries omitted)."""
    rooms = (
        db.query(Classroom)
        .filter(Classroom.is_excluded.is_(False))
        .order_by(Classroom.building_group, Classroom.room_code)
        .all()
    )
    return [
        ClassroomItem(
            room_code=room.room_code,
            building_name=room.building_name,
            building_group=room.building_group,
            target_lat=room.target_lat,
            target_lng=room.target_lng,
        )
        for room in rooms
    ]


@app.post("/api/rooms/sync")
def trigger_room_sync(
    db: Session = Depends(get_db),
    teacher: User = Depends(get_current_teacher),
):
    """Re-scrape the room legend and room timetables without reseeding class sessions."""
    try:
        result = sync_classrooms_and_occupancy(db)
        db.commit()
    except httpx.HTTPError as exc:
        db.rollback()
        raise HTTPException(status_code=502, detail=f"Could not fetch UBB room pages: {exc}")
    return result


# ---------------------------------------------------------------------------
# Feature 03: commute and leave-now alerts
# ---------------------------------------------------------------------------

def _default_commute_buffer() -> int:
    raw = os.getenv("COMMUTE_BUFFER_MINUTES", "5").strip()
    try:
        return max(0, int(raw))
    except ValueError:
        return 5


@app.get("/api/student/commutes", response_model=List[CommuteLegItem])
def list_student_commutes(
    target_date: Optional[date] = Query(None, alias="date"),
    buffer_minutes: Optional[int] = Query(None, ge=0, le=60),
    db: Session = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    """Back-to-back classes in different buildings on one campus day, with leave-by times."""
    user: Optional[User] = db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail=f"User '{user_id}' not found")
    if not user.group:
        return []

    ensure_year_code_loaded(db, user.group)
    anchor = target_date or datetime.now(get_campus_timezone()).date()
    window_start, window_end = campus_day_window_utc(anchor, days=1)
    sessions: List[ClassSession] = (
        _student_sessions_query(db, user)
        .filter(ClassSession.start_time >= window_start, ClassSession.start_time < window_end)
        .order_by(ClassSession.start_time)
        .all()
    )

    buffer = buffer_minutes if buffer_minutes is not None else _default_commute_buffer()
    api_key = os.getenv("GOOGLE_MAPS_API_KEY", "").strip() or None
    legs = build_commute_legs(db, sessions, buffer, api_key=api_key)
    db.commit()  # persists any new Distance Matrix cache rows
    return legs


# ---------------------------------------------------------------------------
# Faculty news (feature 04)
# ---------------------------------------------------------------------------

def _announcement_item(row: FacultyAnnouncement, is_read: bool) -> AnnouncementItem:
    return AnnouncementItem(
        id=row.id,
        title=row.title,
        summary=row.summary,
        url=row.url,
        language=row.language,
        source_section=row.source_section,
        category=row.category,
        published_at=ensure_utc(row.published_at) if row.published_at else None,
        scraped_at=ensure_utc(row.scraped_at),
        is_read=is_read,
    )


def _unread_news_count(db: Session, user_id: str) -> int:
    read_ids = select(UserAnnouncementRead.announcement_id).where(UserAnnouncementRead.user_id == user_id)
    count = db.query(func.count(FacultyAnnouncement.id)).filter(~FacultyAnnouncement.id.in_(read_ids)).scalar()
    return int(count or 0)


def _require_user(db: Session, user_id: str) -> None:
    if db.get(User, user_id) is None:
        raise HTTPException(status_code=404, detail=f"User '{user_id}' not found")


@app.get("/api/news", response_model=NewsFeedResponse)
def list_faculty_news(
    category: Optional[NewsCategory] = Query(None),
    language: Literal["ro", "en", "all"] = Query("all"),
    unread_only: bool = Query(False),
    limit: int = Query(30, ge=1, le=100),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
) -> NewsFeedResponse:
    """Announcements, newest first. unread_count covers all announcements, ignoring the filters."""
    query = db.query(FacultyAnnouncement, UserAnnouncementRead.id.isnot(None).label("is_read")).outerjoin(
        UserAnnouncementRead,
        and_(
            UserAnnouncementRead.announcement_id == FacultyAnnouncement.id,
            UserAnnouncementRead.user_id == user_id,
        ),
    )
    if category is not None:
        query = query.filter(FacultyAnnouncement.category == category)
    if language != "all":
        query = query.filter(FacultyAnnouncement.language == language)
    if unread_only:
        query = query.filter(UserAnnouncementRead.id.is_(None))

    rows = (
        query.order_by(
            func.coalesce(FacultyAnnouncement.published_at, FacultyAnnouncement.scraped_at).desc(),
            FacultyAnnouncement.id,
        )
        .offset(offset)
        .limit(limit)
        .all()
    )
    return NewsFeedResponse(
        items=[_announcement_item(row, bool(is_read)) for row, is_read in rows],
        unread_count=_unread_news_count(db, user_id),
    )


@app.post("/api/news/read-all", response_model=NewsReadResult)
def mark_all_faculty_news_read(
    db: Session = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
) -> NewsReadResult:
    _require_user(db, user_id)
    read_ids = select(UserAnnouncementRead.announcement_id).where(UserAnnouncementRead.user_id == user_id)
    unread_ids = [row[0] for row in db.query(FacultyAnnouncement.id).filter(~FacultyAnnouncement.id.in_(read_ids)).all()]
    now = datetime.now(timezone.utc)
    db.add_all(
        UserAnnouncementRead(user_id=user_id, announcement_id=announcement_id, read_at=now)
        for announcement_id in unread_ids
    )
    try:
        db.commit()
    except IntegrityError:
        # A concurrent request marked some of these read first; the remaining state is still correct.
        db.rollback()
    return NewsReadResult(unread_count=_unread_news_count(db, user_id))


@app.post("/api/news/{announcement_id}/read", response_model=NewsReadResult)
def mark_faculty_news_read(
    announcement_id: str,
    db: Session = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
) -> NewsReadResult:
    """Idempotent: marking an already-read item succeeds without writing a second row."""
    _require_user(db, user_id)
    if db.get(FacultyAnnouncement, announcement_id) is None:
        raise HTTPException(status_code=404, detail="Announcement not found")
    already_read = (
        db.query(UserAnnouncementRead.id)
        .filter(
            UserAnnouncementRead.user_id == user_id,
            UserAnnouncementRead.announcement_id == announcement_id,
        )
        .first()
    )
    if already_read is None:
        db.add(
            UserAnnouncementRead(
                user_id=user_id,
                announcement_id=announcement_id,
                read_at=datetime.now(timezone.utc),
            )
        )
        try:
            db.commit()
        except IntegrityError:
            db.rollback()  # a concurrent request inserted the same row
    return NewsReadResult(unread_count=_unread_news_count(db, user_id))


@app.post("/api/news/refresh", response_model=NewsRefreshResult)
def trigger_faculty_news_refresh(
    db: Session = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
) -> NewsRefreshResult:
    """Scrapes cs.ubbcluj.ro now. 502 only when every required source failed."""
    try:
        result = refresh_faculty_news(db)
    except NewsSourceError as exc:
        raise HTTPException(status_code=502, detail=str(exc))
    return NewsRefreshResult(**result)


# ---------------------------------------------------------------------------
# Instant teacher broadcasts & WebSocket hub (feature 05)
# ---------------------------------------------------------------------------

def _broadcast_item(
    db: Session,
    broadcast: Optional[SessionBroadcast],
    session: ClassSession,
) -> Optional[BroadcastItem]:
    if broadcast is None:
        return None
    return BroadcastItem(
        id=broadcast.id,
        class_session_id=broadcast.class_session_id,
        subject=session.subject,
        category=broadcast.category,
        message=broadcast.message,
        apply_schedule_override=bool(broadcast.apply_schedule_override),
        original_room=broadcast.original_room,
        new_room=broadcast.new_room,
        delay_minutes=broadcast.delay_minutes,
        is_cancelled=bool(broadcast.is_cancelled),
        created_at=ensure_utc(broadcast.created_at),
    )


def _broadcast_event_payload(item: BroadcastItem) -> dict:
    return item.model_dump(mode="json", exclude={"teams"})


def _require_assigned_session(db: Session, teacher: User, class_id: str) -> ClassSession:
    session: Optional[ClassSession] = db.get(ClassSession, class_id)
    if session is None:
        raise HTTPException(status_code=404, detail=f"ClassSession '{class_id}' not found")
    if not _is_teacher_assigned_to_class(teacher, session):
        raise HTTPException(status_code=403, detail="You are not assigned to this class")
    return session


def _enrolled_student_ids(db: Session, sessions: List[ClassSession]) -> List[str]:
    students = db.query(User).filter(User.role == "student", User.group.isnot(None)).all()
    return [
        student.id
        for student in students
        if any(_student_matches_session(student, session) for session in sessions)
    ]


@app.post("/api/teacher/broadcasts", response_model=BroadcastItem, status_code=201)
def create_teacher_broadcast(
    payload: BroadcastCreatePayload,
    db: Session = Depends(get_db),
    teacher: User = Depends(get_current_teacher),
):
    """Saves a broadcast, applies its schedule override, and pushes it to the class and its students."""
    session = _require_assigned_session(db, teacher, payload.class_id)
    sibling_ids = get_sibling_session_ids(db, session)
    canonical = min(sibling_ids)
    siblings = db.query(ClassSession).filter(ClassSession.id.in_(sibling_ids)).all()
    before = effective_state(db, session, sibling_ids)

    apply = payload.apply_schedule_override
    if apply and payload.category == "room_change" and db.get(Classroom, payload.new_room) is None:
        raise HTTPException(status_code=422, detail=f"Unknown room '{payload.new_room}'")

    broadcast = SessionBroadcast(
        class_session_id=canonical,
        teacher_id=teacher.id,
        category=payload.category,
        message=payload.message,
        apply_schedule_override=apply,
        original_room=before.room,
        new_room=payload.new_room if apply and payload.category == "room_change" else None,
        delay_minutes=payload.delay_minutes if apply and payload.category == "delayed_start" else None,
        is_cancelled=apply and payload.category == "cancelled",
        created_at=datetime.now(timezone.utc),
    )
    db.add(broadcast)
    db.commit()
    db.refresh(broadcast)

    item = _broadcast_item(db, broadcast, session)
    ws_manager.publish_threadsafe(
        make_envelope("broadcast.created", canonical, _broadcast_event_payload(item)),
        user_ids=_enrolled_student_ids(db, siblings),
        class_ids=sibling_ids,
    )
    return item


@app.get("/api/teacher/broadcasts/{class_id}", response_model=List[BroadcastItem])
def list_teacher_broadcasts(
    class_id: str,
    db: Session = Depends(get_db),
    teacher: User = Depends(get_current_teacher),
):
    """Active broadcasts for a class and its lecture siblings, newest first."""
    session = _require_assigned_session(db, teacher, class_id)
    sibling_ids = get_sibling_session_ids(db, session)
    rows = (
        db.query(SessionBroadcast)
        .filter(
            SessionBroadcast.class_session_id.in_(sibling_ids),
            SessionBroadcast.is_deleted.is_(False),
        )
        .order_by(SessionBroadcast.created_at.desc(), SessionBroadcast.id.desc())
        .all()
    )
    return [_broadcast_item(db, row, session) for row in rows]


@app.get("/api/student/broadcasts", response_model=List[BroadcastItem])
def list_student_broadcasts(
    db: Session = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    """Broadcasts from the last 7 days for every class in the student's schedule."""
    user: Optional[User] = db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail=f"User '{user_id}' not found")
    if not user.group:
        return []

    sessions: List[ClassSession] = _student_sessions_query(db, user).all()
    class_ids: Set[str] = set()
    for session in sessions:
        class_ids.update(get_sibling_session_ids(db, session))
    if not class_ids:
        return []

    cutoff = datetime.now(timezone.utc) - timedelta(days=BROADCAST_HISTORY_DAYS)
    rows = (
        db.query(SessionBroadcast)
        .filter(
            SessionBroadcast.class_session_id.in_(sorted(class_ids)),
            SessionBroadcast.is_deleted.is_(False),
        )
        .order_by(SessionBroadcast.created_at.desc(), SessionBroadcast.id.desc())
        .all()
    )

    teams_cache: Dict[str, List[TeamsChannel]] = {}
    items: List[BroadcastItem] = []
    for row in rows:
        if ensure_utc(row.created_at) < cutoff:
            continue
        session = db.get(ClassSession, row.class_session_id)
        if session is None:
            continue
        item = _broadcast_item(db, row, session)
        item.teams = _teams_summary(_resolve_teams_for_session(db, session, teams_cache))
        items.append(item)
    return items


@app.delete("/api/teacher/broadcasts/{broadcast_id}", response_model=BroadcastDeleteResult)
def delete_teacher_broadcast(
    broadcast_id: str,
    db: Session = Depends(get_db),
    teacher: User = Depends(get_current_teacher),
):
    """Soft-deletes a broadcast. `reverted` says whether the effective schedule changed."""
    broadcast: Optional[SessionBroadcast] = db.get(SessionBroadcast, broadcast_id)
    if broadcast is None or broadcast.is_deleted:
        raise HTTPException(status_code=404, detail="Broadcast not found")
    session: Optional[ClassSession] = db.get(ClassSession, broadcast.class_session_id)
    if session is None:
        raise HTTPException(status_code=404, detail="ClassSession not found")
    if not _is_teacher_assigned_to_class(teacher, session):
        raise HTTPException(status_code=403, detail="You are not assigned to this class")

    sibling_ids = get_sibling_session_ids(db, session)
    before = effective_signature(effective_state(db, session, sibling_ids))
    broadcast.is_deleted = True
    db.add(broadcast)
    db.commit()
    after = effective_signature(effective_state(db, session, sibling_ids))
    reverted = before != after

    canonical = min(sibling_ids)
    siblings = db.query(ClassSession).filter(ClassSession.id.in_(sibling_ids)).all()
    ws_manager.publish_threadsafe(
        make_envelope(
            "broadcast.deleted",
            canonical,
            {"id": broadcast.id, "class_session_id": canonical, "reverted": reverted},
        ),
        user_ids=_enrolled_student_ids(db, siblings),
        class_ids=sibling_ids,
    )
    return BroadcastDeleteResult(id=broadcast.id, reverted=reverted)


# ---------------------------------------------------------------------------
# Course resources, file uploads, and download grants (feature 06)
# ---------------------------------------------------------------------------

def _require_user(db: Session, user_id: str) -> User:
    user: Optional[User] = db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail=f"User '{user_id}' not found")
    return user


def _user_can_access_subject(db: Session, user: User, subject: str) -> bool:
    """Teachers who teach the subject, and students with it in their schedule or electives."""
    key = subject.strip().lower()
    if user.role == "teacher":
        candidates = db.query(ClassSession).filter(func.lower(func.trim(ClassSession.subject)) == key).all()
        return any(_is_teacher_assigned_to_class(user, session) for session in candidates)
    if user.role == "student" and user.group:
        return any(session.subject.strip().lower() == key for session in _student_sessions_query(db, user).all())
    return False


def _resource_session_access(user: User, session: ClassSession) -> bool:
    if user.role == "teacher":
        return _is_teacher_assigned_to_class(user, session)
    if user.role == "student":
        return _student_matches_session(user, session)
    return False


def _can_view_file(db: Session, user: User, stored: StoredFile) -> bool:
    """The uploader, or anyone who can open a resource that references the file.

    Lab tickets (feature 09) add their own reference check here.
    """
    if stored.uploader_id == user.id:
        return True
    # A lab ticket's attachment is visible to the teacher of that lab.
    for ticket in db.query(LabQueueTicket).filter(LabQueueTicket.attachment_file_id == stored.id).all():
        session = db.get(ClassSession, ticket.class_session_id)
        if user.role == "teacher" and session is not None and _is_teacher_assigned_to_class(user, session):
            return True
    references = db.query(CourseResource).filter(CourseResource.stored_file_id == stored.id).all()
    return any(_user_can_access_subject(db, user, resource.subject) for resource in references)


def _authorized_stored_file(db: Session, user: User, file_id: str) -> StoredFile:
    stored: Optional[StoredFile] = db.get(StoredFile, file_id)
    if stored is None:
        raise HTTPException(status_code=404, detail="File not found")
    if not _can_view_file(db, user, stored):
        raise HTTPException(status_code=403, detail="You do not have access to this file")
    return stored


def _stored_file_item(stored: StoredFile) -> StoredFileItem:
    return StoredFileItem(
        file_id=stored.id,
        filename=stored.original_filename,
        content_type=stored.content_type,
        size_bytes=stored.size_bytes,
        download_url=f"/api/files/{stored.id}",
    )


def _session_start(db: Session, resource: CourseResource) -> datetime:
    session = db.get(ClassSession, resource.class_session_id)
    return ensure_utc(session.start_time) if session else datetime.min.replace(tzinfo=timezone.utc)


def _resource_item(db: Session, resource: CourseResource, user: User) -> CourseResourceItem:
    author = db.get(User, resource.author_id)
    session = db.get(ClassSession, resource.class_session_id)
    stored = db.get(StoredFile, resource.stored_file_id) if resource.stored_file_id else None
    start = ensure_utc(session.start_time) if session else None
    can_verify = user.role == "teacher" and _user_can_access_subject(db, user, resource.subject)
    return CourseResourceItem(
        id=resource.id,
        class_session_id=resource.class_session_id,
        subject=resource.subject,
        resource_type=resource.resource_type,
        title=resource.title,
        description=resource.description,
        author_name=author.name if author else "Unknown",
        author_role=resource.author_role,
        author_attended_session=bool(resource.author_attended_session),
        is_teacher_verified=bool(resource.is_teacher_verified),
        is_pinned=bool(resource.is_pinned),
        external_url=resource.external_url,
        file=_stored_file_item(stored) if stored else None,
        session_date=to_campus_time(start).date().isoformat() if start else None,
        session_time=fmt_time(start) if start else None,
        class_type=session.class_type if session else None,
        created_at=ensure_utc(resource.created_at),
        can_manage=resource.author_id == user.id or can_verify,
        can_verify=can_verify,
    )


@app.post("/api/files/upload", response_model=StoredFileItem, status_code=201)
def upload_file(
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    """Stores an uploaded file so it can be attached to a resource with `stored_file_id`."""
    user = _require_user(db, user_id)
    return _stored_file_item(save_upload(db, user.id, file))


@app.post("/api/files/{file_id}/download-token", response_model=DownloadTokenResponse)
def create_download_token(
    file_id: str,
    db: Session = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    """Returns a 5-minute link for `<a href>` and `<img>` tags. The same access check as the file itself runs first."""
    user = _require_user(db, user_id)
    _authorized_stored_file(db, user, file_id)
    token = make_download_token(file_id, user.id)
    return DownloadTokenResponse(url=f"/api/files/{file_id}?dl={token}")


@app.get("/api/files/{file_id}")
def download_file(
    file_id: str,
    dl: Optional[str] = Query(None),
    authorization: Optional[str] = Header(None),
    db: Session = Depends(get_db),
):
    """Streams a file. Auth is a Bearer header, or a `?dl=` grant from `/download-token`. A login UUID in the query is rejected."""
    if dl is not None:
        grant_user_id = verify_download_token(dl, file_id)
        if grant_user_id is None:
            raise HTTPException(status_code=401, detail="Download link is invalid or has expired")
        user_id = grant_user_id
    else:
        user_id = get_current_user_id(authorization, db)
    user: Optional[User] = db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=401, detail="Unknown user")

    stored = _authorized_stored_file(db, user, file_id)
    path = file_path(stored)
    if not path.is_file():
        raise HTTPException(status_code=404, detail="File is missing on the server")
    return FileResponse(
        path,
        media_type=stored.content_type,
        filename=stored.original_filename,
        content_disposition_type="inline" if is_inline(stored.original_filename) else "attachment",
        headers={"X-Content-Type-Options": "nosniff"},
    )


@app.get("/api/sessions/{class_id}/resources", response_model=List[CourseResourceItem])
def list_session_resources(
    class_id: str,
    db: Session = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    """Materials for one class date, shared with every lecture sibling. Pinned and verified items come first."""
    user = _require_user(db, user_id)
    session: Optional[ClassSession] = db.get(ClassSession, class_id)
    if session is None:
        raise HTTPException(status_code=404, detail=f"ClassSession '{class_id}' not found")
    if not _resource_session_access(user, session):
        raise HTTPException(status_code=403, detail="You do not have access to this class")

    sibling_ids = get_sibling_session_ids(db, session)
    rows = (
        db.query(CourseResource)
        .filter(CourseResource.class_session_id.in_(sibling_ids))
        .order_by(
            CourseResource.is_pinned.desc(),
            CourseResource.is_teacher_verified.desc(),
            CourseResource.created_at.desc(),
            CourseResource.id.desc(),
        )
        .all()
    )
    return [_resource_item(db, row, user) for row in rows]


@app.post("/api/sessions/{class_id}/resources", response_model=CourseResourceItem, status_code=201)
def create_session_resource(
    class_id: str,
    payload: CourseResourceCreatePayload,
    db: Session = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    """Attaches a file, a link, or both to a class date. Teacher posts are verified automatically."""
    user = _require_user(db, user_id)
    session: Optional[ClassSession] = db.get(ClassSession, class_id)
    if session is None:
        raise HTTPException(status_code=404, detail=f"ClassSession '{class_id}' not found")
    if not _resource_session_access(user, session):
        raise HTTPException(status_code=403, detail="You do not have access to this class")
    if user.role == "student" and payload.resource_type not in STUDENT_RESOURCE_TYPES:
        raise HTTPException(status_code=422, detail="Students can share notes, study guides, and links only")

    stored: Optional[StoredFile] = None
    if payload.stored_file_id:
        stored = db.get(StoredFile, payload.stored_file_id)
        if stored is None:
            raise HTTPException(status_code=422, detail="Uploaded file not found")
        if stored.uploader_id != user.id:
            raise HTTPException(status_code=403, detail="You can only attach files you uploaded")

    sibling_ids = get_sibling_session_ids(db, session)
    attended = False
    if user.role == "student":
        attended = (
            db.query(AttendanceRecord.id)
            .filter(
                AttendanceRecord.user_id == user.id,
                AttendanceRecord.class_session_id.in_(sibling_ids),
                AttendanceRecord.status == "Present",
                AttendanceRecord.is_makeup_visit.is_(False),
            )
            .first()
            is not None
        )
    is_teacher = user.role == "teacher"
    resource = CourseResource(
        class_session_id=min(sibling_ids),
        subject=session.subject.strip(),
        author_id=user.id,
        author_role=user.role,
        resource_type=payload.resource_type,
        title=payload.title,
        description=payload.description,
        stored_file_id=stored.id if stored else None,
        external_url=payload.external_url,
        author_attended_session=attended,
        is_teacher_verified=is_teacher,
        verified_by_teacher_id=user.id if is_teacher else None,
        is_pinned=False,
        created_at=datetime.now(timezone.utc),
    )
    db.add(resource)
    db.commit()
    db.refresh(resource)
    return _resource_item(db, resource, user)


@app.patch("/api/teacher/resources/{resource_id}/verify", response_model=CourseResourceItem)
def verify_resource(
    resource_id: str,
    payload: CourseResourceVerifyPayload,
    db: Session = Depends(get_db),
    teacher: User = Depends(get_current_teacher),
):
    """Verifies or pins a resource. Only a teacher who teaches the subject may do this."""
    resource: Optional[CourseResource] = db.get(CourseResource, resource_id)
    if resource is None:
        raise HTTPException(status_code=404, detail="Resource not found")
    if not _user_can_access_subject(db, teacher, resource.subject):
        raise HTTPException(status_code=403, detail="You do not teach this subject")

    if resource.author_role != "teacher":
        resource.is_teacher_verified = payload.is_teacher_verified
        resource.verified_by_teacher_id = teacher.id if payload.is_teacher_verified else None
    if payload.is_pinned is not None:
        resource.is_pinned = payload.is_pinned
    db.add(resource)
    db.commit()
    db.refresh(resource)
    return _resource_item(db, resource, teacher)


@app.delete("/api/resources/{resource_id}", response_model=ResourceDeleteResult)
def delete_resource(
    resource_id: str,
    db: Session = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    """Deletes a resource. The author or a teacher of the subject may do this. The file goes too unless something else uses it."""
    user = _require_user(db, user_id)
    resource: Optional[CourseResource] = db.get(CourseResource, resource_id)
    if resource is None:
        raise HTTPException(status_code=404, detail="Resource not found")
    can_moderate = user.role == "teacher" and _user_can_access_subject(db, user, resource.subject)
    if resource.author_id != user.id and not can_moderate:
        raise HTTPException(status_code=403, detail="You cannot delete this resource")

    file_id = resource.stored_file_id
    db.delete(resource)
    db.commit()
    file_removed = delete_stored_file(db, file_id) if file_id else False
    return ResourceDeleteResult(id=resource_id, file_removed=file_removed)


@app.get("/api/subjects/{subject}/resources", response_model=List[CourseResourceItem])
def list_subject_resources(
    subject: str,
    resource_type: Optional[ResourceType] = Query(None),
    verified_only: bool = Query(False),
    search: Optional[str] = Query(None, max_length=120),
    db: Session = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    """Subject-wide resource library, newest class date first. Filters: type, verified only, and text search."""
    user = _require_user(db, user_id)
    if not _user_can_access_subject(db, user, subject):
        raise HTTPException(status_code=403, detail="You do not have access to this subject")

    query = db.query(CourseResource).filter(
        func.lower(func.trim(CourseResource.subject)) == subject.strip().lower()
    )
    if resource_type:
        query = query.filter(CourseResource.resource_type == resource_type)
    if verified_only:
        query = query.filter(CourseResource.is_teacher_verified.is_(True))
    rows = query.all()
    rows.sort(key=lambda row: (_session_start(db, row), ensure_utc(row.created_at)), reverse=True)

    items = [_resource_item(db, row, user) for row in rows]
    needle = (search or "").strip().lower()
    if needle:
        items = [
            item
            for item in items
            if needle in item.title.lower()
            or needle in (item.description or "").lower()
            or needle in item.author_name.lower()
        ]
    return items


# ---------------------------------------------------------------------------
# Bonus points and activity scores (feature 07)
# ---------------------------------------------------------------------------

def _bonus_entry_items(db: Session, entries: List[BonusPointEntry]) -> List[BonusPointLogItem]:
    if not entries:
        return []
    user_ids = list({e.student_id for e in entries} | {e.teacher_id for e in entries})
    users = {u.id: u for u in db.query(User).filter(User.id.in_(user_ids)).all()}
    session_ids = list({e.class_session_id for e in entries})
    sessions = {s.id: s for s in db.query(ClassSession).filter(ClassSession.id.in_(session_ids)).all()}

    items: List[BonusPointLogItem] = []
    for entry in entries:
        student = users.get(entry.student_id)
        teacher = users.get(entry.teacher_id)
        session = sessions.get(entry.class_session_id)
        created_at = ensure_utc(entry.created_at)
        items.append(
            BonusPointLogItem(
                id=entry.id,
                student_id=entry.student_id,
                student_name=student.name if student else "",
                teacher_id=entry.teacher_id,
                teacher_name=teacher.name if teacher else "",
                class_session_id=entry.class_session_id,
                session_date=ensure_utc(session.start_time) if session else created_at,
                subject=entry.subject,
                class_type=entry.class_type,
                points=round_points(entry.points),
                reason=entry.reason,
                is_voided=bool(entry.is_voided),
                created_at=created_at,
            )
        )
    return items


def _student_bonus_totals(
    db: Session, student_id: str, subject: str, class_session_id: str
) -> Tuple[float, float]:
    """(points in this class session, points for this subject), voided entries excluded."""
    wanted = subject_key(subject)
    session_total = 0.0
    subject_total = 0.0
    rows = (
        db.query(BonusPointEntry)
        .filter(BonusPointEntry.student_id == student_id, BonusPointEntry.is_voided.is_(False))
        .all()
    )
    for entry in rows:
        if subject_key(entry.subject) != wanted:
            continue
        subject_total += entry.points
        if entry.class_session_id == class_session_id:
            session_total += entry.points
    return round_points(session_total), round_points(subject_total)


def _bonus_result(db: Session, entry: BonusPointEntry) -> BonusPointResult:
    session_total, subject_total = _student_bonus_totals(
        db, entry.student_id, entry.subject, entry.class_session_id
    )
    return BonusPointResult(
        entry=_bonus_entry_items(db, [entry])[0],
        session_bonus_points=session_total,
        subject_activity_total=subject_total,
    )


def _teacher_visible_entries(db: Session, teacher: User, entries: List[BonusPointEntry]) -> List[BonusPointEntry]:
    """Entries the teacher awarded, plus entries in a class the teacher is assigned to."""
    other_session_ids = list({e.class_session_id for e in entries if e.teacher_id != teacher.id})
    sessions: Dict[str, ClassSession] = {}
    if other_session_ids:
        sessions = {s.id: s for s in db.query(ClassSession).filter(ClassSession.id.in_(other_session_ids)).all()}
    return [
        e for e in entries
        if e.teacher_id == teacher.id
        or (e.class_session_id in sessions and _is_teacher_assigned_to_class(teacher, sessions[e.class_session_id]))
    ]


def _bonus_query(
    db: Session,
    subject: Optional[str] = None,
    class_type: Optional[str] = None,
    student_id: Optional[str] = None,
    class_session_id: Optional[str] = None,
):
    query = db.query(BonusPointEntry)
    if subject and subject.strip():
        query = query.filter(func.lower(BonusPointEntry.subject) == subject_key(subject))
    if class_type and class_type.strip():
        query = query.filter(BonusPointEntry.class_type == normalize_class_type(class_type))
    if student_id:
        query = query.filter(BonusPointEntry.student_id == student_id)
    if class_session_id:
        query = query.filter(BonusPointEntry.class_session_id == class_session_id)
    return query


def _student_enrolled_subjects(db: Session, student: User) -> List[str]:
    """Subjects on the student's activity page: schedule, chosen electives, and any subject with points."""
    schedule_subjects: List[str] = []
    if student.group:
        schedule_subjects = [s.subject for s in _student_sessions_query(db, student).all()]
    point_subjects = [
        row[0]
        for row in db.query(BonusPointEntry.subject)
        .filter(BonusPointEntry.student_id == student.id)
        .distinct()
        .all()
    ]
    lab_subjects = [
        row[0]
        for row in db.query(LabMilestoneDefinition.subject)
        .join(LabCheckpointGrade, LabCheckpointGrade.milestone_id == LabMilestoneDefinition.id)
        .filter(LabCheckpointGrade.student_id == student.id)
        .distinct()
        .all()
    ]
    return unique_subjects(schedule_subjects + list(student.optionals or []) + point_subjects + lab_subjects)


@app.post("/api/teacher/bonus-points", response_model=BonusPointResult, status_code=201)
def award_bonus_points(
    payload: BonusPointAwardPayload,
    db: Session = Depends(get_db),
    teacher: User = Depends(get_current_teacher),
):
    """Records a bonus or deduction for one student in one class, then pushes it to that student."""
    session = _require_assigned_session(db, teacher, payload.class_id)
    student: Optional[User] = db.get(User, payload.student_id)
    if student is None or student.role != "student":
        raise HTTPException(status_code=404, detail=f"Student '{payload.student_id}' not found")

    sibling_sessions, is_course = _roster_scope(db, teacher, session)
    on_roster = _student_in_roster_scope(student, session, sibling_sessions, is_course)
    has_record = (
        db.query(AttendanceRecord.id)
        .filter(
            AttendanceRecord.user_id == student.id,
            AttendanceRecord.class_session_id.in_([s.id for s in sibling_sessions]),
        )
        .first()
        is not None
    )
    if not on_roster and not has_record:
        raise HTTPException(status_code=403, detail="Student is not enrolled in this class")

    canonical = canonical_session_id(db, session)
    entry = BonusPointEntry(
        student_id=student.id,
        teacher_id=teacher.id,
        class_session_id=canonical,
        subject=session.subject.strip(),
        class_type=normalize_class_type(session.class_type),
        points=payload.points,
        reason=payload.reason,
        source_type="manual",
        is_voided=False,
        created_at=datetime.now(timezone.utc),
    )
    db.add(entry)
    db.commit()
    db.refresh(entry)

    result = _bonus_result(db, entry)
    ws_manager.publish_threadsafe(
        make_envelope(
            "bonus.awarded",
            canonical,
            {
                "entry_id": entry.id,
                "class_session_id": canonical,
                "subject": entry.subject,
                "class_type": entry.class_type,
                "points": result.entry.points,
                "reason": entry.reason,
                "session_bonus_points": result.session_bonus_points,
                "subject_activity_total": result.subject_activity_total,
            },
        ),
        user_ids=[student.id],
    )
    return result


@app.post("/api/teacher/bonus-points/{entry_id}/void", response_model=BonusPointResult)
def void_bonus_point(
    entry_id: str,
    db: Session = Depends(get_db),
    teacher: User = Depends(get_current_teacher),
):
    """Voids an entry. The row stays for the audit trail but no longer counts toward any total."""
    entry: Optional[BonusPointEntry] = db.get(BonusPointEntry, entry_id)
    if entry is None:
        raise HTTPException(status_code=404, detail=f"Bonus point entry '{entry_id}' not found")
    if not _teacher_visible_entries(db, teacher, [entry]):
        raise HTTPException(status_code=403, detail="You are not allowed to void this entry")
    if not entry.is_voided:
        entry.is_voided = True
        db.commit()
        db.refresh(entry)
    return _bonus_result(db, entry)


@app.get("/api/teacher/bonus-points", response_model=List[BonusPointLogItem])
def list_bonus_points(
    subject: Optional[str] = Query(None),
    class_id: Optional[str] = Query(None),
    class_type: Optional[str] = Query(None),
    student_id: Optional[str] = Query(None),
    db: Session = Depends(get_db),
    teacher: User = Depends(get_current_teacher),
):
    """Itemised ledger for the teacher's own classes, newest first. Voided entries stay listed with is_voided."""
    class_session_id: Optional[str] = None
    if class_id:
        session: Optional[ClassSession] = db.get(ClassSession, class_id)
        if session is None:
            raise HTTPException(status_code=404, detail=f"ClassSession '{class_id}' not found")
        class_session_id = canonical_session_id(db, session)
    entries = (
        _bonus_query(db, subject, class_type, student_id, class_session_id)
        .order_by(BonusPointEntry.created_at.desc())
        .all()
    )
    return _bonus_entry_items(db, _teacher_visible_entries(db, teacher, entries))


@app.get("/api/teacher/bonus-points/summary", response_model=List[BonusPointSummaryItem])
def summarize_bonus_points(
    subject: Optional[str] = Query(None),
    group: Optional[str] = Query(None),
    class_type: Optional[str] = Query(None),
    db: Session = Depends(get_db),
    teacher: User = Depends(get_current_teacher),
):
    """Semester totals per student and subject for the teacher's own classes. Voided entries are excluded."""
    entries = _bonus_query(db, subject, class_type).filter(BonusPointEntry.is_voided.is_(False)).all()
    entries = _teacher_visible_entries(db, teacher, entries)
    if not entries:
        return []

    students = {
        u.id: u
        for u in db.query(User).filter(User.id.in_(list({e.student_id for e in entries}))).all()
    }
    group_key = (group or "").strip().lower()
    rows_by_student: Dict[str, List[Tuple[str, str, float]]] = defaultdict(list)
    for entry in entries:
        student = students.get(entry.student_id)
        if student is None:
            continue
        if group_key and (student.group or "").strip().lower() != group_key:
            continue
        rows_by_student[student.id].append((entry.subject, entry.class_type, entry.points))

    summaries: List[BonusPointSummaryItem] = []
    for student_id, rows in rows_by_student.items():
        student = students[student_id]
        for totals in rollup_by_subject(rows).values():
            summaries.append(
                BonusPointSummaryItem(
                    student_id=student.id,
                    student_name=student.name or "",
                    group=student.group or "",
                    subject=totals.subject,
                    total_points=totals.total,
                    breakdown_by_type=totals.breakdown,
                )
            )
    summaries.sort(key=lambda item: (item.subject.casefold(), item.student_name.casefold(), item.student_id))
    return summaries


@app.get("/api/student/activity-scores", response_model=List[SubjectActivitySummary])
def get_student_activity_scores(
    student: User = Depends(get_current_student),
    db: Session = Depends(get_db),
):
    """Activity totals for every enrolled subject (zeros included) and the student's own ledger. Voided entries are hidden."""
    entries = (
        db.query(BonusPointEntry)
        .filter(BonusPointEntry.student_id == student.id, BonusPointEntry.is_voided.is_(False))
        .order_by(BonusPointEntry.created_at.desc())
        .all()
    )
    items_by_id = {item.id: item for item in _bonus_entry_items(db, entries)}
    ids_by_subject: Dict[str, List[str]] = defaultdict(list)
    for entry in entries:
        ids_by_subject[subject_key(entry.subject)].append(entry.id)
    totals = rollup_by_subject((e.subject, e.class_type, e.points) for e in entries)
    lab_totals = _student_lab_totals(db, student)
    quiz_entries_by_subject = _student_quiz_entries(db, student)

    summaries: List[SubjectActivitySummary] = []
    for subject in _student_enrolled_subjects(db, student):
        key = subject_key(subject)
        subject_totals = totals.get(key)
        bonus_total = subject_totals.total if subject_totals else 0.0
        lab_total = lab_totals.get(key, 0.0)
        quiz_entries = quiz_entries_by_subject.get(key, [])
        quiz_total = round_points(sum(item.points_earned for item in quiz_entries))
        summaries.append(
            SubjectActivitySummary(
                subject=subject,
                bonus_total=bonus_total,
                breakdown_by_type=subject_totals.breakdown if subject_totals else {},
                quiz_total=quiz_total,
                lab_total=lab_total,
                continuous_total=round_points(bonus_total + lab_total + quiz_total),
                entries=[items_by_id[entry_id] for entry_id in ids_by_subject.get(key, [])],
                quiz_entries=quiz_entries,
            )
        )
    return summaries


# ---------------------------------------------------------------------------
# Lab milestone matrix (feature 08)
# ---------------------------------------------------------------------------

def _teacher_teaches_subject(db: Session, teacher: User, subject: str) -> bool:
    candidates = db.query(ClassSession).filter(func.lower(ClassSession.subject) == subject_key(subject)).all()
    return any(_is_teacher_assigned_to_class(teacher, s) for s in candidates)


def _current_teaching_week() -> Optional[int]:
    return get_teaching_week_for_date(to_campus_time(datetime.now(timezone.utc)).date())


def _lab_milestone_item(milestone: LabMilestoneDefinition) -> LabMilestoneItem:
    return LabMilestoneItem(
        id=milestone.id,
        subject=milestone.subject,
        group_scope=milestone.group_scope,
        order_index=milestone.order_index,
        title=milestone.title,
        max_points=milestone.max_points,
        due_week=milestone.due_week,
        penalty_per_week=milestone.penalty_per_week,
        max_penalty=milestone.max_penalty,
    )


def _lab_grade_item(grade: LabCheckpointGrade, due_week: Optional[int]) -> LabCheckpointGradeItem:
    return LabCheckpointGradeItem(
        id=grade.id,
        milestone_id=grade.milestone_id,
        student_id=grade.student_id,
        status=grade.status,
        raw_score=grade.raw_score,
        submitted_week=grade.submitted_week,
        due_week=due_week,
        weeks_late=grade.weeks_late or 0,
        penalty_applied=grade.penalty_applied or 0.0,
        penalty_waived=bool(grade.penalty_waived),
        penalty_source=grade.penalty_source,
        manual_penalty=grade.manual_penalty,
        final_score=grade.final_score,
        feedback=grade.feedback,
        graded_by_teacher_id=grade.graded_by_teacher_id,
        updated_at=ensure_utc(grade.updated_at),
    )


def _student_lab_totals(db: Session, student: User) -> Dict[str, float]:
    """Lab points per subject (keyed by subject_key): the sum of the student's final scores in that subject."""
    grades = db.query(LabCheckpointGrade).filter(LabCheckpointGrade.student_id == student.id).all()
    if not grades:
        return {}
    milestone_ids = list({g.milestone_id for g in grades})
    milestones = {
        m.id: m
        for m in db.query(LabMilestoneDefinition).filter(LabMilestoneDefinition.id.in_(milestone_ids)).all()
    }
    per_subject: Dict[str, List[LabCheckpointGrade]] = defaultdict(list)
    for grade in grades:
        milestone = milestones.get(grade.milestone_id)
        if milestone is not None:
            per_subject[subject_key(milestone.subject)].append(grade)
    return {key: matrix_total(items) for key, items in per_subject.items()}


def _matrix_total_for_student(db: Session, subject: str, group_scope: str, student_id: str) -> float:
    milestone_ids = [m.id for m in list_milestones(db, subject, group_scope)]
    if not milestone_ids:
        return 0.0
    grades = (
        db.query(LabCheckpointGrade)
        .filter(
            LabCheckpointGrade.student_id == student_id,
            LabCheckpointGrade.milestone_id.in_(milestone_ids),
        )
        .all()
    )
    return matrix_total(grades)


@app.get("/api/teacher/lab-matrix", response_model=LabMatrixResponse)
def get_lab_matrix(
    subject: str = Query(..., min_length=1, max_length=120),
    group: str = Query(..., min_length=1, max_length=40),
    auto_init: bool = Query(True),
    db: Session = Depends(get_db),
    teacher: User = Depends(get_current_teacher),
):
    """The matrix for one subject and group scope. Creates Lab 1..7 on first fetch unless auto_init=false."""
    subject_name = subject.strip()
    group_scope = group.strip()
    if not subject_name or not group_scope:
        raise HTTPException(status_code=422, detail="subject and group are required")
    if not _teacher_teaches_subject(db, teacher, subject_name):
        raise HTTPException(status_code=403, detail="You do not teach this subject")

    milestones = list_milestones(db, subject_name, group_scope)
    if not milestones and auto_init:
        milestones = ensure_default_milestones(db, teacher.id, subject_name, group_scope, get_semester_weeks())
        db.commit()

    due_by_id = {m.id: m.due_week for m in milestones}
    grades = (
        db.query(LabCheckpointGrade).filter(LabCheckpointGrade.milestone_id.in_(list(due_by_id))).all()
        if due_by_id
        else []
    )
    cells_by_student: Dict[str, Dict[str, LabCheckpointGrade]] = defaultdict(dict)
    for grade in grades:
        cells_by_student[grade.student_id][grade.milestone_id] = grade

    max_possible = round(sum(m.max_points for m in milestones), 2)
    students = [
        s
        for s in db.query(User).filter(User.role == "student").all()
        if _is_student_in_group(s.group or "", group_scope) or s.id in cells_by_student
    ]
    students.sort(key=lambda s: (s.name or "", s.id))

    rows = [
        LabMatrixRow(
            student_id=student.id,
            student_name=student.name or "",
            group=student.group or "",
            total_score=matrix_total(list(cells_by_student.get(student.id, {}).values())),
            max_possible_score=max_possible,
            grades_by_milestone={
                milestone_id: _lab_grade_item(grade, due_by_id.get(milestone_id))
                for milestone_id, grade in cells_by_student.get(student.id, {}).items()
            },
        )
        for student in students
    ]
    return LabMatrixResponse(
        subject=subject_name,
        group_scope=group_scope,
        current_teaching_week=_current_teaching_week(),
        milestones=[_lab_milestone_item(m) for m in milestones],
        rows=rows,
    )


@app.put("/api/teacher/lab-matrix/milestones", response_model=LabMilestonesUpdateResult)
def update_lab_milestones(
    payload: LabMilestonesPayload,
    db: Session = Depends(get_db),
    teacher: User = Depends(get_current_teacher),
):
    """Adds, renames, reorders, or removes milestones. A changed due week or penalty recalculates auto penalties.

    Milestones left out of the payload are removed, but only when they have no grades (409 otherwise).
    """
    subject_name = payload.subject.strip()
    group_scope = payload.group_scope.strip()
    if not _teacher_teaches_subject(db, teacher, subject_name):
        raise HTTPException(status_code=403, detail="You do not teach this subject")

    existing = {m.id: m for m in list_milestones(db, subject_name, group_scope)}
    requested_ids = [item.id for item in payload.milestones if item.id]
    if len(set(requested_ids)) != len(requested_ids):
        raise HTTPException(status_code=422, detail="Each milestone id may appear only once")
    unknown = [mid for mid in requested_ids if mid not in existing]
    if unknown:
        raise HTTPException(status_code=404, detail=f"Unknown milestone '{unknown[0]}'")

    # Validate everything before the first write, so a rejected request changes nothing.
    removed = [m for mid, m in existing.items() if mid not in set(requested_ids)]
    for milestone in removed:
        if db.query(LabCheckpointGrade.id).filter(LabCheckpointGrade.milestone_id == milestone.id).first():
            raise HTTPException(
                status_code=409,
                detail=f"'{milestone.title}' has grades. Clear them before removing it.",
            )
    for item in payload.milestones:
        if not item.id:
            continue
        highest = (
            db.query(func.max(LabCheckpointGrade.raw_score))
            .filter(LabCheckpointGrade.milestone_id == item.id)
            .scalar()
        )
        if highest is not None and highest > item.max_points:
            raise HTTPException(
                status_code=409,
                detail=f"Existing scores in '{existing[item.id].title}' are above the new maximum of {item.max_points}",
            )

    recalculated = skipped_manual = skipped_waived = 0
    for index, item in enumerate(payload.milestones, start=1):
        if item.id:
            milestone = existing[item.id]
            penalty_changed = (
                milestone.due_week != item.due_week
                or milestone.penalty_per_week != item.penalty_per_week
                or milestone.max_penalty != item.max_penalty
            )
        else:
            milestone = LabMilestoneDefinition(
                id=str(uuid.uuid4()),
                teacher_id=teacher.id,
                subject=subject_name,
                group_scope=group_scope,
            )
            db.add(milestone)
            penalty_changed = False
        milestone.order_index = index
        milestone.title = item.title
        milestone.max_points = item.max_points
        milestone.due_week = item.due_week
        milestone.penalty_per_week = item.penalty_per_week
        milestone.max_penalty = item.max_penalty
        db.flush()
        if penalty_changed:
            counts = recalculate_milestone(db, milestone)
            recalculated += counts[0]
            skipped_manual += counts[1]
            skipped_waived += counts[2]

    for milestone in removed:
        db.delete(milestone)
    db.commit()
    return LabMilestonesUpdateResult(
        milestones=[_lab_milestone_item(m) for m in list_milestones(db, subject_name, group_scope)],
        recalculated=recalculated,
        skipped_manual=skipped_manual,
        skipped_waived=skipped_waived,
    )


@app.put("/api/teacher/lab-matrix/grade", response_model=LabGradeResult)
def put_lab_grade(
    payload: LabGradePayload,
    db: Session = Depends(get_db),
    teacher: User = Depends(get_current_teacher),
):
    """Records one cell. Any teacher of the subject may grade, including a student from another group."""
    milestone = db.get(LabMilestoneDefinition, payload.milestone_id)
    if milestone is None:
        raise HTTPException(status_code=404, detail=f"Milestone '{payload.milestone_id}' not found")
    if not _teacher_teaches_subject(db, teacher, milestone.subject):
        raise HTTPException(status_code=403, detail="You do not teach this subject")
    student: Optional[User] = db.get(User, payload.student_id)
    if student is None or student.role != "student":
        raise HTTPException(status_code=404, detail=f"Student '{payload.student_id}' not found")
    if payload.raw_score is not None and payload.raw_score > milestone.max_points:
        raise HTTPException(
            status_code=422,
            detail=f"Raw score cannot exceed the milestone maximum of {milestone.max_points}",
        )

    class_session_id: Optional[str] = None
    if payload.class_session_id:
        session: Optional[ClassSession] = db.get(ClassSession, payload.class_session_id)
        if session is None:
            raise HTTPException(status_code=404, detail=f"ClassSession '{payload.class_session_id}' not found")
        class_session_id = canonical_session_id(db, session)

    submitted_week = payload.submitted_week
    if submitted_week is None and payload.raw_score is not None:
        submitted_week = _current_teaching_week()

    feedback = payload.feedback.strip() if payload.feedback else None
    grade = record_milestone_grade(
        db,
        milestone,
        student.id,
        graded_by_teacher_id=teacher.id,
        status=payload.status,
        raw_score=payload.raw_score,
        submitted_week=submitted_week,
        penalty_waived=payload.penalty_waived,
        manual_penalty=payload.manual_penalty,
        feedback=feedback or None,
        class_session_id=class_session_id,
    )
    db.commit()
    db.refresh(grade)
    return LabGradeResult(
        grade=_lab_grade_item(grade, milestone.due_week),
        total_score=_matrix_total_for_student(db, milestone.subject, milestone.group_scope, student.id),
    )


@app.get("/api/student/lab-progress", response_model=List[StudentLabProgressItem])
def get_student_lab_progress(
    student: User = Depends(get_current_student),
    db: Session = Depends(get_db),
):
    """The student's milestones and grades, by subject. Includes matrices where the student was graded in another group."""
    grades = db.query(LabCheckpointGrade).filter(LabCheckpointGrade.student_id == student.id).all()
    grade_by_milestone = {g.milestone_id: g for g in grades}
    milestones = (
        db.query(LabMilestoneDefinition)
        .order_by(LabMilestoneDefinition.subject, LabMilestoneDefinition.order_index)
        .all()
    )
    relevant = [
        m
        for m in milestones
        if m.id in grade_by_milestone or _is_student_in_group(student.group or "", m.group_scope)
    ]

    names: Dict[str, str] = {}
    by_subject: Dict[str, List[LabMilestoneDefinition]] = defaultdict(list)
    for milestone in relevant:
        key = subject_key(milestone.subject)
        names.setdefault(key, milestone.subject.strip())
        by_subject[key].append(milestone)

    items: List[StudentLabProgressItem] = []
    for key in sorted(by_subject, key=lambda k: names[k].casefold()):
        subject_milestones = by_subject[key]
        cells = [grade_by_milestone.get(m.id) for m in subject_milestones]
        items.append(
            StudentLabProgressItem(
                subject=names[key],
                completed_count=sum(1 for g in cells if g is not None and g.status == "completed"),
                milestone_count=len(subject_milestones),
                total_score=matrix_total([g for g in cells if g is not None]),
                max_possible_score=round(sum(m.max_points for m in subject_milestones), 2),
                milestones=[
                    StudentLabMilestoneItem(
                        milestone=_lab_milestone_item(m),
                        grade=_lab_grade_item(g, m.due_week) if g is not None else None,
                    )
                    for m, g in zip(subject_milestones, cells)
                ],
            )
        )
    return items


# ---------------------------------------------------------------------------
# Visiting labs and the lab demo queue (feature 09)
# ---------------------------------------------------------------------------


def verify_student_present_in_session(
    db: Session,
    student: User,
    class_session_id: str,
    allow_makeup_visit: bool = False,
) -> AttendanceRecord:
    """Shared presence check, reused by polls and Q&A (features 10 and 11).

    The student must be "Present" and either have a heartbeat in the last 120 seconds or be teacher-overridden.
    Sibling sessions count. Visiting-lab records count only when `allow_makeup_visit` is True.
    """
    session = db.get(ClassSession, class_session_id)
    if session is None:
        raise HTTPException(status_code=404, detail=f"ClassSession '{class_session_id}' not found")
    query = db.query(AttendanceRecord).filter(
        AttendanceRecord.user_id == student.id,
        AttendanceRecord.class_session_id.in_(get_sibling_session_ids(db, session)),
    )
    if not allow_makeup_visit:
        query = query.filter(AttendanceRecord.is_makeup_visit.is_(False))

    now = datetime.now(timezone.utc)
    for record in query.all():
        if record.status != "Present":
            continue
        if record.override:
            return record
        seconds_ago = (
            (now - ensure_utc(record.last_seen_at)).total_seconds() if record.last_seen_at else None
        )
        if is_within_presence_window(seconds_ago):
            return record
    raise HTTPException(status_code=403, detail="You must be checked in as Present to join this lab")


def _student_subject_keys(db: Session, student: User) -> Set[str]:
    """Subjects of the student's home schedule and chosen electives, normalized for comparison."""
    keys = {subject_key(s.subject) for s in _student_sessions_query(db, student).all()}
    keys.update(subject_key(name) for name in (student.optionals or []) if name and name.strip())
    return keys


def _require_lab_session(session: ClassSession) -> None:
    if normalize_class_type(session.class_type) != "Laborator":
        raise HTTPException(status_code=400, detail="The lab queue is only available for lab sessions")


def _canonical_lab_session(db: Session, class_id: str) -> Tuple[ClassSession, str]:
    session = db.get(ClassSession, class_id)
    if session is None:
        raise HTTPException(status_code=404, detail=f"ClassSession '{class_id}' not found")
    _require_lab_session(session)
    return session, canonical_session_id(db, session)


def _lab_running(session: ClassSession, state, now: datetime) -> bool:
    """Inside the window from 15 minutes before the (effective) start until the end."""
    start, end = effective_times(session, state)
    return ensure_utc(start) - timedelta(minutes=VISIT_CHECKIN_WINDOW_MINUTES) <= now < ensure_utc(end)


@app.get("/api/student/visiting-labs", response_model=List[VisitingLabItem])
def get_visiting_labs(
    student: User = Depends(get_current_student),
    db: Session = Depends(get_db),
):
    """Running labs of the student's subjects in other groups, which they may visit to demo past milestones."""
    subject_keys = _student_subject_keys(db, student)
    if not subject_keys:
        return []
    now = datetime.now(timezone.utc)
    candidates = (
        db.query(ClassSession)
        .filter(func.lower(func.trim(ClassSession.subject)).in_(sorted(subject_keys)))
        .order_by(ClassSession.start_time)
        .all()
    )
    items: List[VisitingLabItem] = []
    for session in candidates:
        if normalize_class_type(session.class_type) != "Laborator" or _student_matches_session(student, session):
            continue
        state = effective_state(db, session)
        if state.is_cancelled or not _lab_running(session, state, now):
            continue
        start, end = effective_times(session, state)
        checked_in = (
            db.query(AttendanceRecord.id)
            .filter(
                AttendanceRecord.user_id == student.id,
                AttendanceRecord.class_session_id.in_(get_sibling_session_ids(db, session)),
                AttendanceRecord.is_makeup_visit.is_(True),
            )
            .first()
            is not None
        )
        items.append(
            VisitingLabItem(
                class_id=session.id,
                subject=session.subject,
                group=session.required_group,
                time=f"{fmt_time(ensure_utc(start))} - {fmt_time(ensure_utc(end))}",
                room=state.room,
                building_name=state.building_name,
                target_lat=state.target_lat,
                target_lng=state.target_lng,
                already_checked_in=checked_in,
            )
        )
    return items


@app.post("/api/student/visiting-checkin", response_model=VisitingCheckinResult)
def visiting_checkin(
    payload: CheckInPayload,
    student: User = Depends(get_current_student),
    db: Session = Depends(get_db),
):
    """All-or-nothing GPS check-in to a lab of another group. Outside the room nothing is recorded."""
    session: Optional[ClassSession] = db.get(ClassSession, payload.class_id)
    if session is None:
        raise HTTPException(status_code=404, detail=f"ClassSession '{payload.class_id}' not found")
    _require_lab_session(session)
    if subject_key(session.subject) not in _student_subject_keys(db, student):
        raise HTTPException(status_code=403, detail="This subject is not in your schedule")
    if _student_matches_session(student, session):
        raise HTTPException(status_code=409, detail="This is your own lab group. Use the regular check-in.")

    state = effective_state(db, session)
    now = datetime.now(timezone.utc)
    if state.is_cancelled:
        raise HTTPException(status_code=409, detail="This lab has been cancelled")
    if not _lab_running(session, state, now):
        raise HTTPException(status_code=409, detail="This lab is not running right now")

    distance_m = calculate_distance(
        payload.user_lat, payload.user_lng,
        state.target_lat, state.target_lng,
    )
    radius = session.radius_meters or 100.0
    if distance_m > radius:
        return JSONResponse(
            status_code=403,
            content={
                "detail": "You must be inside the visiting lab room to check in",
                "distance_meters": int(round(distance_m)),
                "radius_meters": radius,
            },
        )

    canonical = canonical_session_id(db, session)
    record: Optional[AttendanceRecord] = (
        db.query(AttendanceRecord)
        .filter(
            AttendanceRecord.user_id == student.id,
            AttendanceRecord.class_session_id == canonical,
            AttendanceRecord.is_makeup_visit.is_(True),
        )
        .first()
    )
    if record is None:
        record = AttendanceRecord(
            id=str(uuid.uuid4()),
            user_id=student.id,
            class_session_id=canonical,
            status="Present",
            check_in_time=now,
            last_seen_at=now,
            override=False,
            is_makeup_visit=True,
        )
        db.add(record)
    else:
        record.last_seen_at = now
        if not record.override:
            record.status = "Present"
    db.commit()
    return VisitingCheckinResult(status=record.status, distance_meters=round(distance_m, 2))


def _queue_viewer(db: Session, user_id: str) -> User:
    user: Optional[User] = db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail=f"User '{user_id}' not found")
    if user.role not in ("teacher", "student"):
        raise HTTPException(status_code=403, detail="Only students and teachers can view the lab queue")
    return user


def _can_view_queue(db: Session, viewer: User, session: ClassSession) -> bool:
    if viewer.role == "teacher":
        return _is_teacher_assigned_to_class(viewer, session)
    if _student_matches_session(viewer, session):
        return True
    return (
        db.query(AttendanceRecord.id)
        .filter(
            AttendanceRecord.user_id == viewer.id,
            AttendanceRecord.class_session_id.in_(get_sibling_session_ids(db, session)),
        )
        .first()
        is not None
    )


def _queue_item(
    db: Session,
    viewer: User,
    ticket: LabQueueTicket,
    position: Optional[int] = None,
    wait: Optional[int] = None,
) -> QueueTicketItem:
    """Students see only their own identity and note. Teachers see every ticket."""
    mine = ticket.student_id == viewer.id
    reveal = viewer.role == "teacher" or mine
    student = db.get(User, ticket.student_id)
    milestone = db.get(LabMilestoneDefinition, ticket.milestone_id) if ticket.milestone_id else None
    stored = db.get(StoredFile, ticket.attachment_file_id) if ticket.attachment_file_id else None
    return QueueTicketItem(
        id=ticket.id,
        class_session_id=ticket.class_session_id,
        status=ticket.status,
        is_mine=mine,
        is_makeup_visit=bool(ticket.is_makeup_visit),
        student_id=ticket.student_id if reveal else None,
        student_name=student.name if student and reveal else None,
        student_group=(student.group or "") if student and reveal else None,
        note=ticket.note if reveal else None,
        milestone_id=ticket.milestone_id,
        milestone_title=milestone.title if milestone else None,
        attachment_file_id=ticket.attachment_file_id if reveal else None,
        attachment_download_url=f"/api/files/{stored.id}" if stored and reveal else None,
        queue_position=position,
        estimated_wait_minutes=wait,
        deferred_count=ticket.deferred_count or 0,
        joined_at=ensure_utc(ticket.joined_at),
        called_at=ensure_utc(ticket.called_at) if ticket.called_at else None,
        completed_at=ensure_utc(ticket.completed_at) if ticket.completed_at else None,
    )


def _queue_snapshot(db: Session, viewer: User, canonical: str) -> LabQueueSnapshot:
    now = datetime.now(timezone.utc)
    tickets: List[LabQueueTicket] = (
        db.query(LabQueueTicket).filter(LabQueueTicket.class_session_id == canonical).all()
    )
    waiting = sorted((t for t in tickets if t.status == "waiting"), key=lambda t: t.position_order)
    grading = sorted(
        (t for t in tickets if t.status == "grading"),
        key=lambda t: t.called_at or t.joined_at,
    )
    done = sorted(
        (t for t in tickets if t.status == "done"),
        key=lambda t: t.completed_at or t.joined_at,
        reverse=True,
    )

    samples = [grading_duration_seconds(t.called_at, t.completed_at) for t in done[:RECENT_SAMPLE_LIMIT]]
    average = average_grading_seconds(s for s in samples if s is not None)
    current_ticket = grading[0] if grading else None
    remaining = (
        remaining_current_seconds(ensure_utc(current_ticket.called_at), now, average)
        if current_ticket is not None and current_ticket.called_at is not None
        else None
    )

    current_item = _queue_item(db, viewer, current_ticket, wait=0) if current_ticket is not None else None
    waiting_items = [
        _queue_item(
            db,
            viewer,
            ticket,
            position=index + 1,
            wait=estimate_wait_minutes(index, average, remaining),
        )
        for index, ticket in enumerate(waiting)
    ]
    recent_done = [_queue_item(db, viewer, ticket) for ticket in done[:RECENT_DONE_LIMIT]]
    my_ticket = next((item for item in [current_item, *waiting_items] if item and item.is_mine), None)
    return LabQueueSnapshot(
        class_id=canonical,
        current_grading=current_item,
        waiting=waiting_items,
        recent_done=recent_done,
        avg_minutes_per_student=round(average / 60.0, 1),
        my_ticket=my_ticket,
    )


def _publish_queue_updated(
    db: Session,
    canonical: str,
    user_ids: Tuple[str, ...] = (),
    extra: Optional[Dict[str, str]] = None,
) -> None:
    """Call after commit. Session subscribers refetch the queue; `user_ids` also get the event directly."""
    grading_id = (
        db.query(LabQueueTicket.id)
        .filter(LabQueueTicket.class_session_id == canonical, LabQueueTicket.status == "grading")
        .order_by(LabQueueTicket.called_at)
        .first()
    )
    waiting_count = (
        db.query(func.count(LabQueueTicket.id))
        .filter(LabQueueTicket.class_session_id == canonical, LabQueueTicket.status == "waiting")
        .scalar()
        or 0
    )
    payload: Dict[str, object] = {
        "grading_ticket_id": grading_id[0] if grading_id else None,
        "waiting_count": int(waiting_count),
    }
    if extra:
        payload.update(extra)
    ws_manager.publish_threadsafe(
        make_envelope("queue.updated", canonical, payload),
        user_ids=user_ids,
        class_ids=[canonical],
    )


@app.get("/api/queue/{class_id}", response_model=LabQueueSnapshot)
def get_lab_queue(
    class_id: str,
    user_id: str = Depends(get_current_user_id),
    db: Session = Depends(get_db),
):
    viewer = _queue_viewer(db, user_id)
    session, canonical = _canonical_lab_session(db, class_id)
    if not _can_view_queue(db, viewer, session):
        raise HTTPException(status_code=403, detail="You cannot view this lab queue")
    return _queue_snapshot(db, viewer, canonical)


@app.post("/api/queue/{class_id}/join", response_model=LabQueueSnapshot, status_code=201)
def join_lab_queue(
    class_id: str,
    payload: QueueJoinPayload,
    student: User = Depends(get_current_student),
    db: Session = Depends(get_db),
):
    session, canonical = _canonical_lab_session(db, class_id)
    verify_student_present_in_session(db, student, class_id, allow_makeup_visit=True)

    if payload.milestone_id:
        milestone = db.get(LabMilestoneDefinition, payload.milestone_id)
        if milestone is None or subject_key(milestone.subject) != subject_key(session.subject):
            raise HTTPException(status_code=422, detail="Choose a milestone of this lab's subject")
    if payload.attachment_file_id:
        stored = db.get(StoredFile, payload.attachment_file_id)
        if stored is None:
            raise HTTPException(status_code=422, detail="Uploaded file not found")
        if stored.uploader_id != student.id:
            raise HTTPException(status_code=403, detail="You can only attach files you uploaded")

    already_queued = (
        db.query(LabQueueTicket.id)
        .filter(
            LabQueueTicket.class_session_id == canonical,
            LabQueueTicket.student_id == student.id,
            LabQueueTicket.status.in_(ACTIVE_STATUSES),
        )
        .first()
    )
    if already_queued is not None:
        raise HTTPException(status_code=409, detail="You are already in the queue")

    is_makeup = not _student_matches_session(student, session)
    # position_order is unique per session. A race on join is retried once, then reported as a conflict.
    for attempt in range(2):
        max_order = (
            db.query(func.max(LabQueueTicket.position_order))
            .filter(LabQueueTicket.class_session_id == canonical)
            .scalar()
        )
        db.add(
            LabQueueTicket(
                id=str(uuid.uuid4()),
                class_session_id=canonical,
                student_id=student.id,
                milestone_id=payload.milestone_id,
                note=payload.note,
                attachment_file_id=payload.attachment_file_id,
                is_makeup_visit=is_makeup,
                status="waiting",
                position_order=next_position_order(max_order),
                deferred_count=0,
                joined_at=datetime.now(timezone.utc),
            )
        )
        try:
            db.commit()
            break
        except IntegrityError:
            db.rollback()
            if attempt == 1:
                raise HTTPException(status_code=409, detail="The queue changed while you joined. Try again.")

    _publish_queue_updated(db, canonical)
    return _queue_snapshot(db, student, canonical)


@app.delete("/api/queue/tickets/{ticket_id}")
def cancel_queue_ticket(
    ticket_id: str,
    user_id: str = Depends(get_current_user_id),
    db: Session = Depends(get_db),
):
    """A student leaves the queue. Only a waiting ticket can be cancelled."""
    ticket: Optional[LabQueueTicket] = db.get(LabQueueTicket, ticket_id)
    if ticket is None:
        raise HTTPException(status_code=404, detail=f"Queue ticket '{ticket_id}' not found")
    if ticket.student_id != user_id:
        raise HTTPException(status_code=403, detail="You can only leave your own ticket")
    if ticket.status != "waiting":
        raise HTTPException(status_code=409, detail="Only a waiting ticket can be cancelled")
    ticket.status = "cancelled"
    db.commit()
    _publish_queue_updated(db, ticket.class_session_id)
    return {"status": "cancelled", "ticket_id": ticket_id}


def _teacher_lab_session(db: Session, teacher: User, class_id: str) -> Tuple[ClassSession, str]:
    session, canonical = _canonical_lab_session(db, class_id)
    if not _is_teacher_assigned_to_class(teacher, session):
        raise HTTPException(status_code=403, detail="You do not teach this class")
    return session, canonical


def _teacher_ticket(db: Session, teacher: User, ticket_id: str) -> Tuple[LabQueueTicket, ClassSession]:
    ticket: Optional[LabQueueTicket] = db.get(LabQueueTicket, ticket_id)
    if ticket is None:
        raise HTTPException(status_code=404, detail=f"Queue ticket '{ticket_id}' not found")
    session: Optional[ClassSession] = db.get(ClassSession, ticket.class_session_id)
    if session is None or not _is_teacher_assigned_to_class(teacher, session):
        raise HTTPException(status_code=403, detail="You do not teach this class")
    return ticket, session


def _apply_queue_grade(
    db: Session,
    teacher: User,
    session: ClassSession,
    ticket: LabQueueTicket,
    payload: QueueGradePayload,
) -> None:
    """Writes the grade into the lab matrix (feature 08). Validates everything before the cell changes."""
    milestone_id = payload.milestone_id or ticket.milestone_id
    if not milestone_id:
        raise HTTPException(status_code=422, detail="Choose a milestone to grade in the lab matrix")
    milestone = db.get(LabMilestoneDefinition, milestone_id)
    if milestone is None:
        raise HTTPException(status_code=404, detail=f"Milestone '{milestone_id}' not found")
    if subject_key(milestone.subject) != subject_key(session.subject):
        raise HTTPException(status_code=422, detail="This milestone belongs to another subject")
    if payload.raw_score is not None and payload.raw_score > milestone.max_points:
        raise HTTPException(
            status_code=422,
            detail=f"Raw score cannot exceed the milestone maximum of {milestone.max_points}",
        )
    submitted_week = payload.submitted_week
    if submitted_week is None and payload.raw_score is not None:
        submitted_week = _current_teaching_week()
    record_milestone_grade(
        db,
        milestone,
        ticket.student_id,
        graded_by_teacher_id=teacher.id,
        status=payload.status,
        raw_score=payload.raw_score,
        submitted_week=submitted_week,
        penalty_waived=payload.penalty_waived,
        manual_penalty=payload.manual_penalty,
        feedback=(payload.feedback or "").strip() or None,
        class_session_id=ticket.class_session_id,
    )


def _current_grading_ticket(db: Session, canonical: str) -> Optional[LabQueueTicket]:
    return (
        db.query(LabQueueTicket)
        .filter(LabQueueTicket.class_session_id == canonical, LabQueueTicket.status == "grading")
        .order_by(LabQueueTicket.called_at, LabQueueTicket.position_order)
        .first()
    )


@app.post("/api/teacher/queue/{class_id}/next", response_model=LabQueueSnapshot)
def call_next_ticket(
    class_id: str,
    payload: Optional[QueueGradePayload] = None,
    teacher: User = Depends(get_current_teacher),
    db: Session = Depends(get_db),
):
    """Completes the student being graded (optionally grading them) and calls the next waiting student.

    Nothing skips a student automatically. Use `defer` to send someone to the back.
    """
    session, canonical = _teacher_lab_session(db, teacher, class_id)
    now = datetime.now(timezone.utc)
    current = _current_grading_ticket(db, canonical)
    if payload is not None:
        if current is None:
            raise HTTPException(status_code=409, detail="No student is being graded right now")
        _apply_queue_grade(db, teacher, session, current, payload)
    if current is not None:
        current.status = "done"
        current.completed_at = now

    upcoming = (
        db.query(LabQueueTicket)
        .filter(LabQueueTicket.class_session_id == canonical, LabQueueTicket.status == "waiting")
        .order_by(LabQueueTicket.position_order)
        .first()
    )
    if upcoming is not None:
        upcoming.status = "grading"
        upcoming.called_at = now
    db.commit()

    _publish_queue_updated(db, canonical)
    if upcoming is not None:
        ws_manager.publish_threadsafe(
            make_envelope(
                "queue.called",
                canonical,
                {"ticket_id": upcoming.id, "class_session_id": canonical, "subject": session.subject},
            ),
            user_ids=[upcoming.student_id],
        )
    return _queue_snapshot(db, teacher, canonical)


@app.post("/api/teacher/queue/tickets/{ticket_id}/defer", response_model=LabQueueSnapshot)
def defer_queue_ticket(
    ticket_id: str,
    teacher: User = Depends(get_current_teacher),
    db: Session = Depends(get_db),
):
    """Sends a waiting or grading student to the back of the queue. Explicit teacher action only."""
    ticket, _session = _teacher_ticket(db, teacher, ticket_id)
    if ticket.status not in ("waiting", "grading"):
        raise HTTPException(status_code=409, detail="Only a waiting or grading ticket can be sent to the back")
    max_order = (
        db.query(func.max(LabQueueTicket.position_order))
        .filter(LabQueueTicket.class_session_id == ticket.class_session_id)
        .scalar()
    )
    ticket.position_order = next_position_order(max_order)
    ticket.status = "waiting"
    ticket.called_at = None
    ticket.deferred_count = (ticket.deferred_count or 0) + 1
    db.commit()

    _publish_queue_updated(
        db,
        ticket.class_session_id,
        user_ids=(ticket.student_id,),
        extra={"deferred_ticket_id": ticket.id},
    )
    return _queue_snapshot(db, teacher, ticket.class_session_id)


@app.post("/api/teacher/queue/tickets/{ticket_id}/complete", response_model=LabQueueSnapshot)
def complete_queue_ticket(
    ticket_id: str,
    payload: Optional[QueueGradePayload] = None,
    teacher: User = Depends(get_current_teacher),
    db: Session = Depends(get_db),
):
    """Finishes a ticket without calling the next student (end of lab, or a break)."""
    ticket, session = _teacher_ticket(db, teacher, ticket_id)
    if ticket.status not in ("waiting", "grading"):
        raise HTTPException(status_code=409, detail="This ticket is already finished")
    if payload is not None:
        _apply_queue_grade(db, teacher, session, ticket, payload)
    ticket.status = "done"
    ticket.completed_at = datetime.now(timezone.utc)
    db.commit()

    _publish_queue_updated(db, ticket.class_session_id)
    return _queue_snapshot(db, teacher, ticket.class_session_id)


# ---------------------------------------------------------------------------
# Live polls and pop quizzes (feature 10)
# ---------------------------------------------------------------------------

POLL_LIST_LIMIT = 20


def _poll_or_404(db: Session, poll_id: str) -> LivePoll:
    poll: Optional[LivePoll] = db.get(LivePoll, poll_id)
    if poll is None:
        raise HTTPException(status_code=404, detail=f"Poll '{poll_id}' not found")
    return poll


def _teacher_poll(db: Session, teacher: User, poll_id: str) -> LivePoll:
    poll = _poll_or_404(db, poll_id)
    session = db.get(ClassSession, poll.class_session_id)
    if session is None or not _is_teacher_assigned_to_class(teacher, session):
        raise HTTPException(status_code=403, detail="You do not teach this class")
    return poll


def _poll_options(db: Session, poll: LivePoll) -> List[LivePollOption]:
    return (
        db.query(LivePollOption)
        .filter(LivePollOption.poll_id == poll.id)
        .order_by(LivePollOption.order_index)
        .all()
    )


def _poll_counts(db: Session, poll: LivePoll, options: List[LivePollOption]) -> Tuple[Dict[str, int], int]:
    rows = db.query(QuizResponse.selected_option_ids).filter(QuizResponse.poll_id == poll.id).all()
    return option_counts([o.id for o in options], (row[0] or [] for row in rows))


def _sync_poll_expiration(db: Session, poll: LivePoll, now: datetime) -> bool:
    """Closes an open poll whose timer has run out. Returns True when it closed just now."""
    if poll.status == "open" and is_expired(ensure_utc(poll.expires_at) if poll.expires_at else None, now):
        poll.status = "closed"
        poll.closed_at = poll.expires_at
        db.commit()
        return True
    return False


def _poll_item(db: Session, viewer: User, poll: LivePoll) -> PollItem:
    """Counts and answers follow the rules: a quiz hides counts and correct answers until it closes, and the
    teacher always sees them. A student's own score is shown only after the quiz closes."""
    options = _poll_options(db, poll)
    counts, total = _poll_counts(db, poll, options)
    is_teacher = viewer.role == "teacher"
    results_visible = is_teacher or poll.mode == "poll" or poll.status == "closed"
    answers_visible = is_teacher or poll.status == "closed"

    my_response: Optional[PollMyResponse] = None
    if viewer.role == "student":
        response = (
            db.query(QuizResponse)
            .filter(
                QuizResponse.poll_id == poll.id,
                QuizResponse.voter_hash == voter_hash(poll.id, viewer.id),
            )
            .first()
        )
        if response is not None:
            scored = poll.status == "closed"
            my_response = PollMyResponse(
                selected_option_ids=list(response.selected_option_ids or []),
                points_earned=response.points_earned if scored and poll.mode == "quiz" else None,
                is_correct=response.is_correct if scored else None,
                submitted_at=ensure_utc(response.submitted_at),
            )

    return PollItem(
        id=poll.id,
        class_session_id=poll.class_session_id,
        subject=poll.subject,
        class_type=poll.class_type,
        mode=poll.mode,
        selection_mode=poll.selection_mode,
        question=poll.question,
        is_anonymous=bool(poll.is_anonymous),
        partial_credit=bool(poll.partial_credit),
        max_points=poll.max_points,
        status=poll.status,
        duration_seconds=poll.duration_seconds,
        opened_at=ensure_utc(poll.opened_at),
        expires_at=ensure_utc(poll.expires_at) if poll.expires_at else None,
        closed_at=ensure_utc(poll.closed_at) if poll.closed_at else None,
        total_responses=total,
        results_visible=results_visible,
        options=[
            PollOptionItem(
                id=option.id,
                text=option.text,
                order_index=option.order_index,
                count=counts.get(option.id, 0) if results_visible else 0,
                percentage=percentage(counts.get(option.id, 0), total) if results_visible else 0.0,
                is_correct=bool(option.is_correct) if answers_visible else None,
            )
            for option in options
        ],
        my_response=my_response,
    )


def _publish_class_event(event_type: str, canonical: str, payload: Dict[str, object], user_ids: Tuple[str, ...] = ()) -> None:
    """Call after commit. Session subscribers get the event; `user_ids` get it on their user socket too."""
    ws_manager.publish_threadsafe(
        make_envelope(event_type, canonical, payload),
        user_ids=user_ids,
        class_ids=[canonical],
    )


def _checked_in_user_ids(db: Session, session: ClassSession) -> Tuple[str, ...]:
    """Students marked Present for this lesson or a sibling (not visitors). Polls notify them directly."""
    rows = (
        db.query(AttendanceRecord.user_id)
        .filter(
            AttendanceRecord.class_session_id.in_(get_sibling_session_ids(db, session)),
            AttendanceRecord.status == "Present",
            AttendanceRecord.is_makeup_visit.is_(False),
        )
        .distinct()
        .all()
    )
    return tuple(row[0] for row in rows)


def _poll_opened_payload(poll: LivePoll) -> Dict[str, object]:
    return {
        "poll_id": poll.id,
        "class_session_id": poll.class_session_id,
        "subject": poll.subject,
        "mode": poll.mode,
        "question": poll.question,
        "expires_at": ensure_utc(poll.expires_at).isoformat() if poll.expires_at else None,
        "duration_seconds": poll.duration_seconds,
    }


def _publish_tally(db: Session, poll: LivePoll) -> None:
    options = _poll_options(db, poll)
    counts, total = _poll_counts(db, poll, options)
    payload: Dict[str, object] = {"poll_id": poll.id, "total_responses": total}
    # Quiz counts stay private until the quiz closes, so students only get the totals. Teachers read the
    # breakdown from the poll itself.
    if poll.mode == "poll":
        payload["options"] = [
            {"id": o.id, "count": counts.get(o.id, 0), "percentage": percentage(counts.get(o.id, 0), total)}
            for o in options
        ]
    _publish_class_event("poll.tally", poll.class_session_id, payload)


@app.post("/api/teacher/polls", response_model=PollItem, status_code=201)
def create_poll(
    payload: PollCreatePayload,
    teacher: User = Depends(get_current_teacher),
    db: Session = Depends(get_db),
):
    """Opens a poll or a pop quiz for a class the teacher teaches. Quizzes are never anonymous."""
    session: Optional[ClassSession] = db.get(ClassSession, payload.class_id)
    if session is None:
        raise HTTPException(status_code=404, detail=f"ClassSession '{payload.class_id}' not found")
    if not _is_teacher_assigned_to_class(teacher, session):
        raise HTTPException(status_code=403, detail="You do not teach this class")

    canonical = canonical_session_id(db, session)
    now = datetime.now(timezone.utc)
    poll = LivePoll(
        id=str(uuid.uuid4()),
        class_session_id=canonical,
        teacher_id=teacher.id,
        subject=session.subject,
        class_type=session.class_type,
        mode=payload.mode,
        selection_mode=payload.selection_mode,
        question=payload.question,
        is_anonymous=payload.is_anonymous,
        partial_credit=payload.partial_credit,
        max_points=payload.max_points,
        status="open",
        duration_seconds=payload.duration_seconds,
        opened_at=now,
        expires_at=compute_expires_at(now, payload.duration_seconds),
        closed_at=None,
    )
    db.add(poll)
    for index, option in enumerate(payload.options):
        db.add(
            LivePollOption(
                id=str(uuid.uuid4()),
                poll_id=poll.id,
                order_index=index,
                text=option.text,
                is_correct=option.is_correct,
            )
        )
    db.commit()

    _publish_class_event("poll.opened", canonical, _poll_opened_payload(poll), _checked_in_user_ids(db, session))
    return _poll_item(db, teacher, poll)


@app.post("/api/teacher/polls/{poll_id}/extend", response_model=PollItem)
def extend_poll(
    poll_id: str,
    payload: PollExtendPayload,
    teacher: User = Depends(get_current_teacher),
    db: Session = Depends(get_db),
):
    """Adds time to an open poll. A quiz closed within the last two minutes can be reopened the same way."""
    poll = _teacher_poll(db, teacher, poll_id)
    now = datetime.now(timezone.utc)
    add = timedelta(seconds=payload.add_seconds)
    if poll.status == "closed":
        closed_at = ensure_utc(poll.closed_at) if poll.closed_at else None
        if closed_at is None or (now - closed_at).total_seconds() > REOPEN_WINDOW_SECONDS:
            raise HTTPException(status_code=409, detail="This poll closed too long ago to reopen")
        poll.status = "open"
        poll.closed_at = None
        poll.expires_at = now + add
    else:
        base = max(now, ensure_utc(poll.expires_at)) if poll.expires_at else now
        poll.expires_at = base + add
    db.commit()
    _publish_class_event(
        "poll.opened",
        poll.class_session_id,
        _poll_opened_payload(poll),
    )
    return _poll_item(db, teacher, poll)


@app.post("/api/teacher/polls/{poll_id}/close", response_model=PollItem)
def close_poll(
    poll_id: str,
    teacher: User = Depends(get_current_teacher),
    db: Session = Depends(get_db),
):
    """Closes a poll now. For a quiz this reveals the correct answers and every student's score."""
    poll = _teacher_poll(db, teacher, poll_id)
    if poll.status == "open":
        poll.status = "closed"
        poll.closed_at = datetime.now(timezone.utc)
        db.commit()
        _publish_class_event("poll.closed", poll.class_session_id, {"poll_id": poll.id, "mode": poll.mode})
    return _poll_item(db, teacher, poll)


@app.get("/api/sessions/{class_id}/polls", response_model=List[PollItem])
def list_session_polls(
    class_id: str,
    user_id: str = Depends(get_current_user_id),
    db: Session = Depends(get_db),
):
    """Recent polls and quizzes for a class and its sibling sessions. Students who can view the class see them."""
    viewer = _queue_viewer(db, user_id)
    session: Optional[ClassSession] = db.get(ClassSession, class_id)
    if session is None:
        raise HTTPException(status_code=404, detail=f"ClassSession '{class_id}' not found")
    if not _can_view_queue(db, viewer, session):
        raise HTTPException(status_code=403, detail="You cannot view the polls of this class")

    canonical = canonical_session_id(db, session)
    polls = (
        db.query(LivePoll)
        .filter(LivePoll.class_session_id == canonical)
        .order_by(LivePoll.opened_at.desc())
        .limit(POLL_LIST_LIMIT)
        .all()
    )
    now = datetime.now(timezone.utc)
    for poll in polls:
        if _sync_poll_expiration(db, poll, now):
            _publish_class_event("poll.closed", canonical, {"poll_id": poll.id, "mode": poll.mode})
    return [_poll_item(db, viewer, poll) for poll in polls]


@app.post("/api/polls/{poll_id}/respond", response_model=PollItem)
def respond_to_poll(
    poll_id: str,
    payload: PollRespondPayload,
    student: User = Depends(get_current_student),
    db: Session = Depends(get_db),
):
    """Submits one answer. Needs a live presence check (home lessons only, not visiting labs) and an open poll."""
    poll = _poll_or_404(db, poll_id)
    now = datetime.now(timezone.utc)
    if _sync_poll_expiration(db, poll, now):
        _publish_class_event("poll.closed", poll.class_session_id, {"poll_id": poll.id, "mode": poll.mode})
    if poll.status != "open" or is_expired(ensure_utc(poll.expires_at) if poll.expires_at else None, now):
        raise HTTPException(status_code=409, detail="This poll has closed")

    verify_student_present_in_session(db, student, poll.class_session_id, allow_makeup_visit=False)

    options = _poll_options(db, poll)
    option_ids = {option.id for option in options}
    chosen = list(dict.fromkeys(payload.option_ids))
    if any(option_id not in option_ids for option_id in chosen):
        raise HTTPException(status_code=422, detail="One of the selected options does not belong to this poll")
    if poll.selection_mode == "single_choice" and len(chosen) != 1:
        raise HTTPException(status_code=422, detail="Choose exactly one option")

    digest = voter_hash(poll.id, student.id)
    if db.query(QuizResponse.id).filter(QuizResponse.poll_id == poll.id, QuizResponse.voter_hash == digest).first():
        raise HTTPException(status_code=409, detail="You have already responded to this poll")

    if poll.mode == "quiz":
        correct_ids = [option.id for option in options if option.is_correct]
        points, is_correct = score_quiz(
            poll.selection_mode, bool(poll.partial_credit), correct_ids, chosen, poll.max_points
        )
        max_points = poll.max_points
        user_id: Optional[str] = student.id
    else:
        points, is_correct, max_points = 0.0, None, 0.0
        user_id = None if poll.is_anonymous else student.id

    db.add(
        QuizResponse(
            id=str(uuid.uuid4()),
            poll_id=poll.id,
            user_id=user_id,
            voter_hash=digest,
            class_session_id=poll.class_session_id,
            selected_option_ids=chosen,
            is_correct=is_correct,
            points_earned=points,
            max_points=max_points,
            submitted_at=now,
        )
    )
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="You have already responded to this poll")

    _publish_tally(db, poll)
    return _poll_item(db, student, poll)


@app.get("/api/teacher/polls/{poll_id}/results", response_model=PollResultsResponse)
def get_poll_results(
    poll_id: str,
    teacher: User = Depends(get_current_teacher),
    db: Session = Depends(get_db),
):
    """Histogram plus every named response. Anonymous polls have no named rows."""
    poll = _teacher_poll(db, teacher, poll_id)
    rows: List[PollResultRow] = []
    responses = (
        db.query(QuizResponse)
        .filter(QuizResponse.poll_id == poll.id, QuizResponse.user_id.isnot(None))
        .order_by(QuizResponse.submitted_at)
        .all()
    )
    for response in responses:
        student = db.get(User, response.user_id)
        rows.append(
            PollResultRow(
                student_id=response.user_id,
                student_name=student.name if student else "",
                group=(student.group or "") if student else "",
                selected_option_ids=list(response.selected_option_ids or []),
                points_earned=response.points_earned if poll.mode == "quiz" else None,
                is_correct=response.is_correct,
                submitted_at=ensure_utc(response.submitted_at),
            )
        )
    return PollResultsResponse(poll=_poll_item(db, teacher, poll), responses=rows)


def _student_quiz_entries(db: Session, student: User) -> Dict[str, List[QuizEntryItem]]:
    """Graded quiz responses by subject. Only closed quizzes count, so a score never leaks while a quiz is open."""
    rows = (
        db.query(QuizResponse, LivePoll)
        .join(LivePoll, LivePoll.id == QuizResponse.poll_id)
        .filter(
            QuizResponse.user_id == student.id,
            LivePoll.mode == "quiz",
            LivePoll.status == "closed",
        )
        .order_by(QuizResponse.submitted_at.desc())
        .all()
    )
    by_subject: Dict[str, List[QuizEntryItem]] = defaultdict(list)
    for response, poll in rows:
        by_subject[subject_key(poll.subject)].append(
            QuizEntryItem(
                poll_id=poll.id,
                question=poll.question,
                points_earned=response.points_earned,
                max_points=response.max_points,
                submitted_at=ensure_utc(response.submitted_at),
            )
        )
    return by_subject


# WebSockets. Auth: ?token=<uuid>, or a first frame {"type": "auth", "token": "<uuid>"} within 5 seconds.
# Close codes: 4001 unauthorized, 4003 not allowed to subscribe to this class.

# ---------------------------------------------------------------------------
# Anonymous Q&A wall (feature 11). Questions carry no author; upvotes are linked only by a keyed digest.
# ---------------------------------------------------------------------------


def _qa_or_404(db: Session, question_id: str) -> QAQuestion:
    question: Optional[QAQuestion] = db.get(QAQuestion, question_id)
    if question is None:
        raise HTTPException(status_code=404, detail=f"Question '{question_id}' not found")
    return question


def _qa_public(question: QAQuestion, has_upvoted: bool = False) -> QAQuestionItem:
    return QAQuestionItem(
        id=question.id,
        class_session_id=question.class_session_id,
        subject=question.subject,
        body=question.body,
        upvote_count=question.upvote_count,
        is_answered=bool(question.is_answered),
        teacher_reply=question.teacher_reply,
        is_pinned=bool(question.is_pinned),
        is_hidden=bool(question.is_hidden),
        created_at=ensure_utc(question.created_at),
        has_upvoted=has_upvoted,
    )


def _qa_items(db: Session, viewer: User, questions: List[QAQuestion]) -> List[QAQuestionItem]:
    """`has_upvoted` for a student comes from one bulk lookup of their digests. Teachers never vote."""
    voted: Set[str] = set()
    if viewer.role == "student" and questions:
        digest_to_question = {voter_digest(q.id, viewer.id): q.id for q in questions}
        rows = (
            db.query(QAUpvoteDigest.question_id, QAUpvoteDigest.voter_digest)
            .filter(QAUpvoteDigest.voter_digest.in_(list(digest_to_question)))
            .all()
        )
        voted = {question_id for question_id, digest in rows if digest_to_question.get(digest) == question_id}
    return [_qa_public(q, has_upvoted=q.id in voted) for q in questions]


def _qa_event_payload(question: QAQuestion) -> Dict[str, object]:
    """Realtime payloads carry the anonymous fields only. Each viewer's own `has_upvoted` stays out of them."""
    return _qa_public(question).model_dump(mode="json", exclude={"has_upvoted"})


def _qa_sorted(questions: List[QAQuestion]) -> List[QAQuestion]:
    return sorted(
        questions,
        key=lambda q: wall_sort_key(bool(q.is_pinned), bool(q.is_answered), q.upvote_count, ensure_utc(q.created_at)),
    )


@app.get("/api/sessions/{class_id}/qa", response_model=List[QAQuestionItem])
def list_session_qa(
    class_id: str,
    include_hidden: bool = Query(False),
    viewer_id: str = Depends(get_current_user_id),
    db: Session = Depends(get_db),
):
    """The class's live wall, sorted for reading. Only teachers can opt in to hidden questions."""
    viewer: Optional[User] = db.get(User, viewer_id)
    if viewer is None:
        raise HTTPException(status_code=404, detail=f"User '{viewer_id}' not found")
    session: Optional[ClassSession] = db.get(ClassSession, class_id)
    if session is None:
        raise HTTPException(status_code=404, detail=f"ClassSession '{class_id}' not found")
    if not _can_view_queue(db, viewer, session):
        raise HTTPException(status_code=403, detail="You cannot view the Q&A of this class")

    query = db.query(QAQuestion).filter(QAQuestion.class_session_id == canonical_session_id(db, session))
    if not (include_hidden and viewer.role == "teacher"):
        query = query.filter(QAQuestion.is_hidden.is_(False))
    return _qa_items(db, viewer, _qa_sorted(query.all()))


@app.post("/api/sessions/{class_id}/qa", response_model=QAQuestionItem, status_code=201)
def ask_question(
    class_id: str,
    payload: QACreatePayload,
    student: User = Depends(get_current_student),
    db: Session = Depends(get_db),
):
    """Posts an anonymous question. Only a student checked in as Present may post (`403` otherwise).

    The presence rule is the lesson window: a heartbeat within 120 seconds means the lesson is running, so
    posting closes when the class ends. Visiting-lab check-ins do not count.
    """
    session: Optional[ClassSession] = db.get(ClassSession, class_id)
    if session is None:
        raise HTTPException(status_code=404, detail=f"ClassSession '{class_id}' not found")
    verify_student_present_in_session(db, student, class_id, allow_makeup_visit=False)

    canonical = canonical_session_id(db, session)
    question = QAQuestion(
        id=str(uuid.uuid4()),
        class_session_id=canonical,
        subject=session.subject,
        body=payload.body,
        upvote_count=1,
        is_answered=False,
        teacher_reply=None,
        is_pinned=False,
        is_hidden=False,
        created_at=datetime.now(timezone.utc),
    )
    db.add(question)
    # The author's own upvote is recorded, so the author cannot upvote their question a second time.
    db.add(
        QAUpvoteDigest(
            id=str(uuid.uuid4()),
            question_id=question.id,
            voter_digest=voter_digest(question.id, student.id),
        )
    )
    db.commit()
    db.refresh(question)
    _publish_class_event("qa.created", canonical, _qa_event_payload(question))
    return _qa_public(question, has_upvoted=True)


@app.post("/api/qa/{question_id}/upvote", response_model=QAQuestionItem)
def toggle_question_upvote(
    question_id: str,
    student: User = Depends(get_current_student),
    db: Session = Depends(get_db),
):
    """Toggles the student's upvote on a question. Needs the same presence as posting."""
    question = _qa_or_404(db, question_id)
    if question.is_hidden:
        raise HTTPException(status_code=404, detail=f"Question '{question_id}' not found")
    verify_student_present_in_session(db, student, question.class_session_id, allow_makeup_visit=False)

    digest = voter_digest(question.id, student.id)
    existing = (
        db.query(QAUpvoteDigest)
        .filter(QAUpvoteDigest.question_id == question.id, QAUpvoteDigest.voter_digest == digest)
        .first()
    )
    try:
        if existing is not None:
            db.delete(existing)
            question.upvote_count = QAQuestion.upvote_count - 1
            has_upvoted = False
        else:
            db.add(QAUpvoteDigest(id=str(uuid.uuid4()), question_id=question.id, voter_digest=digest))
            question.upvote_count = QAQuestion.upvote_count + 1
            has_upvoted = True
        db.commit()
    except IntegrityError:
        # A concurrent duplicate from the same student: the first insert already counted it, so nothing changes.
        db.rollback()
        has_upvoted = True
    db.refresh(question)
    _publish_class_event(
        "qa.upvoted",
        question.class_session_id,
        {"question_id": question.id, "upvote_count": question.upvote_count},
    )
    return _qa_public(question, has_upvoted=has_upvoted)


@app.patch("/api/teacher/qa/{question_id}", response_model=QAQuestionItem)
def moderate_question(
    question_id: str,
    payload: QAModerationPayload,
    teacher: User = Depends(get_current_teacher),
    db: Session = Depends(get_db),
):
    """A teacher answers, pins, replies to, or hides a question. Nothing here links a question to a student."""
    question = _qa_or_404(db, question_id)
    session: Optional[ClassSession] = db.get(ClassSession, question.class_session_id)
    if session is None or not _is_teacher_assigned_to_class(teacher, session):
        raise HTTPException(status_code=403, detail="You do not teach this class")

    changes = payload.model_dump(exclude_unset=True)
    for flag in ("is_answered", "is_pinned", "is_hidden"):
        if changes.get(flag) is not None:
            setattr(question, flag, changes[flag])
    if "teacher_reply" in changes:
        question.teacher_reply = changes["teacher_reply"]
    db.commit()
    db.refresh(question)
    _publish_class_event("qa.updated", question.class_session_id, _qa_event_payload(question))
    return _qa_public(question)


@app.get("/api/subjects/{subject}/qa-archive", response_model=List[QAArchiveDay])
def subject_qa_archive(
    subject: str,
    viewer_id: str = Depends(get_current_user_id),
    db: Session = Depends(get_db),
):
    """Read-only archive of a subject's visible questions, grouped by the day they were asked, newest day first."""
    viewer: Optional[User] = db.get(User, viewer_id)
    if viewer is None:
        raise HTTPException(status_code=404, detail=f"User '{viewer_id}' not found")
    questions = (
        db.query(QAQuestion)
        .filter(QAQuestion.subject == subject, QAQuestion.is_hidden.is_(False))
        .all()
    )
    by_day: Dict[str, List[QAQuestion]] = defaultdict(list)
    for question in questions:
        by_day[ensure_utc(question.created_at).date().isoformat()].append(question)
    return [
        QAArchiveDay(session_date=day, questions=_qa_items(db, viewer, _qa_sorted(by_day[day])))
        for day in sorted(by_day, reverse=True)
    ]


# ---------------------------------------------------------------------------
# Elective reviews (feature 12). Reviews are anonymous on the way out; a student may review only a verified course.
# ---------------------------------------------------------------------------


def _optional_subject_names(db: Session) -> Dict[str, str]:
    """subject_key -> canonical name, for every optional course in the timetable."""
    names: Dict[str, str] = {}
    for (name,) in db.query(ClassSession.subject).filter(ClassSession.is_optional.is_(True)).distinct().all():
        if name and name.strip():
            names.setdefault(subject_key(name), name.strip())
    return names


def _canonical_optional_subject(db: Session, subject: str) -> Optional[str]:
    return _optional_subject_names(db).get(subject_key(subject))


def _attended_regular_count(db: Session, student: User, canonical_subject: str) -> int:
    """Distinct regular Present records in this optional course. Visiting-lab check-ins never count."""
    wanted = subject_key(canonical_subject)
    rows = (
        db.query(AttendanceRecord.id, ClassSession.subject)
        .join(ClassSession, ClassSession.id == AttendanceRecord.class_session_id)
        .filter(
            AttendanceRecord.user_id == student.id,
            AttendanceRecord.status == "Present",
            AttendanceRecord.is_makeup_visit.is_(False),
            ClassSession.is_optional.is_(True),
        )
        .all()
    )
    return len({record_id for record_id, name in rows if subject_key(name) == wanted})


def _student_lists_optional(student: User, canonical_subject: str) -> bool:
    wanted = subject_key(canonical_subject)
    return any(subject_key(name) == wanted for name in (student.optionals or []) if name and name.strip())


def resolve_elective_verification(db: Session, student: User, canonical_subject: str) -> Optional[str]:
    """The student's badge for an optional course, or None. Attendance verification is saved the first time it is earned."""
    completed = (
        db.query(CompletedElective)
        .filter(CompletedElective.user_id == student.id, CompletedElective.subject == canonical_subject)
        .first()
    )
    if completed is not None:
        return badge_for_method(completed.verification_method)
    if not _student_lists_optional(student, canonical_subject):
        return None
    if _attended_regular_count(db, student, canonical_subject) < min_attendance():
        return None
    db.add(
        CompletedElective(
            id=str(uuid.uuid4()),
            user_id=student.id,
            subject=canonical_subject,
            verification_method=METHOD_ATTENDANCE,
            verified_by_teacher_id=None,
            academic_year_label=None,
            verified_at=datetime.now(timezone.utc),
        )
    )
    db.commit()
    return BADGE_ATTENDANCE


def _review_item(review: ElectiveReview) -> ElectiveReviewItem:
    return ElectiveReviewItem(
        id=review.id,
        subject=review.subject,
        verification_badge=review.verification_badge,
        reviewer_year_code=review.reviewer_year_code,
        workload_rating=review.workload_rating,
        project_heaviness=review.project_heaviness,
        quality_rating=review.quality_rating,
        exam_format=review.exam_format,
        would_recommend=bool(review.would_recommend),
        comment=review.comment,
        created_at=ensure_utc(review.created_at),
        updated_at=ensure_utc(review.updated_at),
    )


def _public_review(review: ElectiveReview) -> PublicElectiveReviewItem:
    return PublicElectiveReviewItem(
        verification_badge=review.verification_badge,
        reviewer_year_code=review.reviewer_year_code,
        workload_rating=review.workload_rating,
        project_heaviness=review.project_heaviness,
        quality_rating=review.quality_rating,
        exam_format=review.exam_format,
        would_recommend=bool(review.would_recommend),
        comment=review.comment,
        created_at=ensure_utc(review.created_at),
    )


def _course_insights(db: Session, canonical_subject: str) -> ElectiveCourseInsights:
    reviews = (
        db.query(ElectiveReview)
        .filter(ElectiveReview.subject == canonical_subject)
        .order_by(ElectiveReview.created_at.desc())
        .all()
    )
    return ElectiveCourseInsights(
        subject=canonical_subject,
        review_count=len(reviews),
        avg_workload=average_rating([r.workload_rating for r in reviews]),
        avg_project_heaviness=average_rating([r.project_heaviness for r in reviews]),
        avg_quality=average_rating([r.quality_rating for r in reviews]),
        recommend_percent=recommend_percent([bool(r.would_recommend) for r in reviews]),
        common_exam_formats=common_exam_formats([r.exam_format for r in reviews]),
        reviews=[_public_review(r) for r in reviews[:10]],
    )


@app.get("/api/electives/reviews", response_model=List[ElectiveCourseInsights])
def list_elective_insights(
    subject: Optional[str] = Query(None),
    db: Session = Depends(get_db),
):
    """Public and anonymous, with no login: the config form shows it before the student signs in."""
    names = _optional_subject_names(db)
    if subject is not None:
        names = {key: name for key, name in names.items() if key == subject_key(subject)}
    return [_course_insights(db, name) for name in sorted(names.values())]


@app.get("/api/student/electives/eligible", response_model=List[ElectiveEligibilityItem])
def list_elective_eligibility(
    student: User = Depends(get_current_student),
    db: Session = Depends(get_db),
):
    """Every optional course the student lists or has completed, with the progress toward a review."""
    names = _optional_subject_names(db)
    canonical_subjects: Set[str] = set()
    for name in student.optionals or []:
        if name and name.strip() and subject_key(name) in names:
            canonical_subjects.add(names[subject_key(name)])
    canonical_subjects.update(
        row[0] for row in db.query(CompletedElective.subject).filter(CompletedElective.user_id == student.id).all()
    )

    required = min_attendance()
    items: List[ElectiveEligibilityItem] = []
    for canonical in sorted(canonical_subjects):
        badge = resolve_elective_verification(db, student, canonical)
        review = (
            db.query(ElectiveReview)
            .filter(ElectiveReview.user_id == student.id, ElectiveReview.subject == canonical)
            .first()
        )
        items.append(
            ElectiveEligibilityItem(
                subject=canonical,
                eligible=badge is not None,
                badge=badge,
                present_count=_attended_regular_count(db, student, canonical),
                required_count=required,
                my_review=_review_item(review) if review is not None else None,
            )
        )
    return items


@app.post("/api/student/electives/reviews", response_model=ElectiveReviewItem)
def submit_elective_review(
    payload: ElectiveReviewPayload,
    student: User = Depends(get_current_student),
    db: Session = Depends(get_db),
):
    """Creates or edits the student's review of a verified optional course. `403` until the course is verified."""
    canonical = _canonical_optional_subject(db, payload.subject)
    if canonical is None:
        raise HTTPException(status_code=404, detail=f"'{payload.subject}' is not an optional course")
    badge = resolve_elective_verification(db, student, canonical)
    if badge is None:
        raise HTTPException(
            status_code=403,
            detail=f"Attend at least {min_attendance()} regular classes of this course, or ask a teacher to verify you",
        )

    now = datetime.now(timezone.utc)
    review = (
        db.query(ElectiveReview)
        .filter(ElectiveReview.user_id == student.id, ElectiveReview.subject == canonical)
        .first()
    )
    if review is None:
        review = ElectiveReview(
            id=str(uuid.uuid4()),
            user_id=student.id,
            subject=canonical,
            created_at=now,
        )
        db.add(review)
    review.verification_badge = badge
    review.reviewer_year_code = payload.reviewer_year_code
    review.workload_rating = payload.workload_rating
    review.project_heaviness = payload.project_heaviness
    review.quality_rating = payload.quality_rating
    review.exam_format = payload.exam_format
    review.would_recommend = payload.would_recommend
    review.comment = payload.comment
    review.updated_at = now
    db.commit()
    db.refresh(review)
    return _review_item(review)


@app.post("/api/teacher/electives/verify", response_model=ElectiveVerifyResult)
def verify_elective_completion(
    payload: ElectiveVerifyPayload,
    teacher: User = Depends(get_current_teacher),
    db: Session = Depends(get_db),
):
    """A teacher of the optional course verifies a student's completion. Existing reviews get the new badge."""
    student: Optional[User] = db.get(User, payload.student_id)
    if student is None or student.role != "student":
        raise HTTPException(status_code=404, detail=f"Student '{payload.student_id}' not found")
    canonical = _canonical_optional_subject(db, payload.subject)
    if canonical is None:
        raise HTTPException(status_code=404, detail=f"'{payload.subject}' is not an optional course")

    optional_sessions = db.query(ClassSession).filter(ClassSession.is_optional.is_(True)).all()
    taught = any(
        subject_key(session.subject) == subject_key(canonical) and _is_teacher_assigned_to_class(teacher, session)
        for session in optional_sessions
    )
    if not taught:
        raise HTTPException(status_code=403, detail="You do not teach this course")

    now = datetime.now(timezone.utc)
    completed = (
        db.query(CompletedElective)
        .filter(CompletedElective.user_id == student.id, CompletedElective.subject == canonical)
        .first()
    )
    if completed is None:
        completed = CompletedElective(id=str(uuid.uuid4()), user_id=student.id, subject=canonical)
        db.add(completed)
    completed.verification_method = METHOD_TEACHER
    completed.verified_by_teacher_id = teacher.id
    completed.academic_year_label = payload.academic_year_label
    completed.verified_at = now
    db.query(ElectiveReview).filter(
        ElectiveReview.user_id == student.id,
        ElectiveReview.subject == canonical,
    ).update({"verification_badge": BADGE_TEACHER}, synchronize_session=False)
    db.commit()
    return ElectiveVerifyResult(
        student_id=student.id,
        subject=canonical,
        badge=BADGE_TEACHER,
        academic_year_label=payload.academic_year_label,
    )


# ---------------------------------------------------------------------------
# Exam & retake tracker (feature 13). Exams are a schedule of their own: they never feed the attendance heartbeat.
# ---------------------------------------------------------------------------


def _known_subject_names(db: Session) -> Dict[str, str]:
    """subject_key -> canonical name, over the timetable and the published exams."""
    names: Dict[str, str] = {}
    for source in (db.query(ClassSession.subject).distinct().all(), db.query(ExamSession.subject).distinct().all()):
        for (name,) in source:
            if name and name.strip():
                names.setdefault(subject_key(name), name.strip())
    return names


def _taught_subject_keys(db: Session, teacher: User) -> Set[str]:
    return {subject_key(s.subject) for s in db.query(ClassSession).all() if _is_teacher_assigned_to_class(teacher, s)}


def _physical_room(db: Session, room_code: str) -> Classroom:
    room: Optional[Classroom] = db.get(Classroom, room_code.strip())
    if room is None or room.is_excluded:
        raise HTTPException(status_code=422, detail=f"Unknown room '{room_code}'")
    return room


def _exam_values(db: Session, teacher: User, payload: ExamPayload) -> Dict[str, object]:
    """Checks an exam before it is saved: a subject the teacher teaches, a valid window and scope, and known rooms."""
    taught = _taught_subject_keys(db, teacher)
    if subject_key(payload.subject) not in taught:
        raise HTTPException(status_code=403, detail="You do not teach this subject")
    start = ensure_utc(payload.start_time)
    end = ensure_utc(payload.end_time)
    if end <= start:
        raise HTTPException(status_code=422, detail="The exam must end after it starts")
    scope = payload.target_scope.strip()
    if not is_valid_scope(scope):
        raise HTTPException(
            status_code=422,
            detail="Use a group (933/1), a base group (933), a range (931-932), a year code (IE3), optional, or retake_pool",
        )
    primary = _physical_room(db, payload.primary_room)
    splits = [
        {"label": split.label.strip(), "room": _physical_room(db, split.room).room_code}
        for split in payload.seat_splits
    ]
    canonical_subject = _known_subject_names(db).get(subject_key(payload.subject), payload.subject.strip())
    return {
        "subject": canonical_subject,
        "exam_type": payload.exam_type,
        "target_scope": scope,
        "start_time": start,
        "end_time": end,
        "primary_room": primary.room_code,
        "building_name": primary.building_name,
        "seat_splits": splits,
        "seat_split_note": payload.seat_split_note,
    }


def _exam_item(exam: ExamSession) -> ExamItem:
    return ExamItem(
        id=exam.id,
        subject=exam.subject,
        exam_type=exam.exam_type,
        target_scope=exam.target_scope,
        start_time=ensure_utc(exam.start_time),
        end_time=ensure_utc(exam.end_time),
        primary_room=exam.primary_room,
        building_name=exam.building_name,
        seat_splits=[SeatSplitItem(**split) for split in (exam.seat_splits or [])],
        seat_split_note=exam.seat_split_note,
        created_at=ensure_utc(exam.created_at),
    )


def _owned_exam(db: Session, teacher: User, exam_id: str) -> ExamSession:
    exam: Optional[ExamSession] = db.get(ExamSession, exam_id)
    if exam is None:
        raise HTTPException(status_code=404, detail=f"Exam '{exam_id}' not found")
    if exam.teacher_id != teacher.id:
        raise HTTPException(status_code=403, detail="Only the teacher who published this exam can change it")
    return exam


@app.get("/api/teacher/exams", response_model=List[ExamItem])
def list_teacher_exams(
    teacher: User = Depends(get_current_teacher),
    db: Session = Depends(get_db),
):
    """Exams this teacher published, or for a subject they teach, soonest first."""
    taught = _taught_subject_keys(db, teacher)
    exams = db.query(ExamSession).order_by(ExamSession.start_time).all()
    return [_exam_item(e) for e in exams if e.teacher_id == teacher.id or subject_key(e.subject) in taught]


@app.post("/api/teacher/exams", response_model=ExamItem, status_code=201)
def create_exam(
    payload: ExamPayload,
    teacher: User = Depends(get_current_teacher),
    db: Session = Depends(get_db),
):
    values = _exam_values(db, teacher, payload)
    exam = ExamSession(id=str(uuid.uuid4()), teacher_id=teacher.id, created_at=datetime.now(timezone.utc), **values)
    db.add(exam)
    db.commit()
    db.refresh(exam)
    return _exam_item(exam)


@app.put("/api/teacher/exams/{exam_id}", response_model=ExamItem)
def update_exam(
    exam_id: str,
    payload: ExamPayload,
    teacher: User = Depends(get_current_teacher),
    db: Session = Depends(get_db),
):
    exam = _owned_exam(db, teacher, exam_id)
    for field, value in _exam_values(db, teacher, payload).items():
        setattr(exam, field, value)
    db.commit()
    db.refresh(exam)
    return _exam_item(exam)


@app.delete("/api/teacher/exams/{exam_id}")
def delete_exam(
    exam_id: str,
    teacher: User = Depends(get_current_teacher),
    db: Session = Depends(get_db),
):
    exam = _owned_exam(db, teacher, exam_id)
    db.delete(exam)
    db.commit()
    return {"message": "Exam deleted"}


def _pinned_subjects(db: Session, student: User) -> List[str]:
    rows = db.query(StudentPinnedRetake.subject).filter(StudentPinnedRetake.student_id == student.id).all()
    return sorted(row[0] for row in rows)


def _exam_is_for_student(exam: ExamSession, student: User, optional_keys: Set[str]) -> bool:
    """The standard match: the exam's scope names the student's group, or it is an optional course they list."""
    if exam.target_scope == RETAKE_POOL:
        return False
    if exam.target_scope == OPTIONAL_SCOPE:
        return subject_key(exam.subject) in optional_keys
    return _is_student_in_group(student.group, exam.target_scope)


def _is_pinned_retake(exam: ExamSession, pinned_keys: Set[str]) -> bool:
    """A retake of a subject the student pinned from an earlier year."""
    return subject_key(exam.subject) in pinned_keys and (exam.exam_type == "Retake" or exam.target_scope == RETAKE_POOL)


@app.get("/api/student/exams", response_model=StudentExamsResponse)
def list_student_exams(
    student: User = Depends(get_current_student),
    db: Session = Depends(get_db),
):
    """Upcoming exams that match the student's group or optionals, plus any retake they pinned. Changes no group."""
    now = datetime.now(timezone.utc)
    pinned_names = _pinned_subjects(db, student)
    pinned_keys = {subject_key(name) for name in pinned_names}
    optional_keys = {subject_key(name) for name in (student.optionals or []) if name and name.strip()}
    components = parse_group_components(student.group) if student.group else {}
    base_group = components.get("base_group", "")
    year_code = components.get("year_code")

    items: List[StudentExamItem] = []
    upcoming = db.query(ExamSession).filter(ExamSession.end_time >= now).order_by(ExamSession.start_time).all()
    for exam in upcoming:
        pinned_match = _is_pinned_retake(exam, pinned_keys)
        if not (pinned_match or _exam_is_for_student(exam, student, optional_keys)):
            continue
        splits = list(exam.seat_splits or [])
        items.append(
            StudentExamItem(
                id=exam.id,
                subject=exam.subject,
                exam_type=exam.exam_type,
                target_scope=exam.target_scope,
                start_time=ensure_utc(exam.start_time),
                end_time=ensure_utc(exam.end_time),
                primary_room=exam.primary_room,
                building_name=exam.building_name,
                seat_splits=[SeatSplitItem(**split) for split in splits],
                seat_split_note=exam.seat_split_note,
                resolved_room_for_me=resolve_seat(splits, student.group or "", base_group, year_code),
                is_pinned_retake=pinned_match,
                seconds_until_start=seconds_until(ensure_utc(exam.start_time).timestamp() * 1000, now.timestamp() * 1000),
            )
        )
    return StudentExamsResponse(exams=items, pinned_retake_subjects=pinned_names)


@app.get("/api/exams/subjects", response_model=List[str])
def list_exam_subjects(
    user_id: str = Depends(get_current_user_id),
    db: Session = Depends(get_db),
):
    """Every subject in the timetable or with an exam, for the retake search."""
    return sorted(_known_subject_names(db).values())


@app.post("/api/student/retakes/pin", response_model=RetakePinsResponse)
def pin_retake(
    payload: RetakePinPayload,
    student: User = Depends(get_current_student),
    db: Session = Depends(get_db),
):
    canonical = _known_subject_names(db).get(subject_key(payload.subject))
    if canonical is None:
        raise HTTPException(status_code=404, detail=f"'{payload.subject}' is not a known subject")
    already = (
        db.query(StudentPinnedRetake)
        .filter(StudentPinnedRetake.student_id == student.id, StudentPinnedRetake.subject == canonical)
        .first()
    )
    if already is None:
        db.add(
            StudentPinnedRetake(
                id=str(uuid.uuid4()),
                student_id=student.id,
                subject=canonical,
                pinned_at=datetime.now(timezone.utc),
            )
        )
        db.commit()
    return RetakePinsResponse(pinned_retake_subjects=_pinned_subjects(db, student))


@app.delete("/api/student/retakes/pin/{subject}", response_model=RetakePinsResponse)
def unpin_retake(
    subject: str,
    student: User = Depends(get_current_student),
    db: Session = Depends(get_db),
):
    wanted = subject_key(subject)
    rows = db.query(StudentPinnedRetake).filter(StudentPinnedRetake.student_id == student.id).all()
    for row in rows:
        if subject_key(row.subject) == wanted:
            db.delete(row)
    db.commit()
    return RetakePinsResponse(pinned_retake_subjects=_pinned_subjects(db, student))


# ---------------------------------------------------------------------------
# Office hours booking (feature 14)
# ---------------------------------------------------------------------------


def _iso_utc(value: datetime) -> str:
    return ensure_utc(value).isoformat().replace("+00:00", "Z")


def _rule_item(rule: OfficeHourRule) -> OfficeHourRuleItem:
    return OfficeHourRuleItem(
        id=rule.id,
        teacher_id=rule.teacher_id,
        day_of_week=rule.day_of_week,
        start_time_local=rule.start_time_local,
        end_time_local=rule.end_time_local,
        location_type=rule.location_type,
        room=rule.room,
        building_name=rule.building_name,
        meeting_url=rule.meeting_url,
        notes=rule.notes,
        is_active=bool(rule.is_active),
    )


def _office_hour_participants(db: Session, booking: OfficeHourBooking) -> Tuple[Optional[User], Optional[User]]:
    return db.get(User, booking.teacher_id), db.get(User, booking.student_id)


def _booking_item(db: Session, booking: OfficeHourBooking) -> OfficeHourBookingItem:
    teacher, student = _office_hour_participants(db, booking)
    return OfficeHourBookingItem(
        id=booking.id,
        rule_id=booking.rule_id,
        teacher_id=booking.teacher_id,
        teacher_name=teacher.name if teacher else "",
        student_id=booking.student_id,
        student_name=student.name if student else "",
        slot_start=ensure_utc(booking.slot_start),
        slot_end=ensure_utc(booking.slot_end),
        location_type=booking.location_type,
        location_detail=booking.location_detail,
        agenda_note=booking.agenda_note,
        status=booking.status,
        cancelled_by=booking.cancelled_by,
        cancellation_reason=booking.cancellation_reason,
        created_at=ensure_utc(booking.created_at),
    )


def _confirmed_booking_at(
    db: Session,
    slot_start: datetime,
    *,
    teacher_id: Optional[str] = None,
    student_id: Optional[str] = None,
) -> Optional[OfficeHourBooking]:
    query = db.query(OfficeHourBooking).filter(
        OfficeHourBooking.status == "confirmed",
        OfficeHourBooking.slot_start == slot_start,
    )
    if teacher_id is not None:
        query = query.filter(OfficeHourBooking.teacher_id == teacher_id)
    if student_id is not None:
        query = query.filter(OfficeHourBooking.student_id == student_id)
    return query.first()


def _participant_booking(db: Session, booking_id: str, user_id: str) -> OfficeHourBooking:
    booking = db.get(OfficeHourBooking, booking_id)
    if booking is None:
        raise HTTPException(status_code=404, detail="Consultation not found")
    if user_id not in (booking.teacher_id, booking.student_id):
        raise HTTPException(status_code=403, detail="Only the teacher or student in this consultation can do that")
    return booking


def _owned_office_hour_rule(db: Session, teacher: User, rule_id: str) -> OfficeHourRule:
    rule = db.get(OfficeHourRule, rule_id)
    if rule is None:
        raise HTTPException(status_code=404, detail=f"Office-hours block '{rule_id}' not found")
    if rule.teacher_id != teacher.id:
        raise HTTPException(status_code=403, detail="Only the teacher who published this block can change it")
    return rule


def _notify_office_hour(booking: OfficeHourBooking) -> None:
    ws_manager.publish_threadsafe(
        make_envelope(
            "office_hours.updated",
            None,
            {
                "booking_id": booking.id,
                "status": booking.status,
                "cancelled_by": booking.cancelled_by,
                "slot_start": _iso_utc(booking.slot_start),
            },
        ),
        user_ids=[booking.teacher_id, booking.student_id],
    )


@app.post("/api/teacher/office-hours/rules", response_model=OfficeHourRuleItem, status_code=201)
def create_office_hour_rule(
    payload: OfficeHourRulePayload,
    teacher: User = Depends(get_current_teacher),
    db: Session = Depends(get_db),
):
    """A weekly block. In-person blocks need a known room; online blocks need a meeting link."""
    start, end = validate_window(payload.start_time_local, payload.end_time_local)
    room_code: Optional[str] = None
    building: Optional[str] = None
    meeting_url: Optional[str] = None
    if payload.location_type == "in_person":
        classroom = _physical_room(db, (payload.room or "").strip())
        room_code = classroom.room_code
        building = classroom.building_name
    else:
        meeting_url = (payload.meeting_url or "").strip()
    rule = OfficeHourRule(
        id=str(uuid.uuid4()),
        teacher_id=teacher.id,
        day_of_week=payload.day_of_week,
        start_time_local=f"{start:%H:%M}",
        end_time_local=f"{end:%H:%M}",
        slot_minutes=SLOT_MINUTES,
        location_type=payload.location_type,
        room=room_code,
        building_name=building,
        meeting_url=meeting_url,
        notes=(payload.notes or "").strip() or None,
        is_active=True,
        created_at=datetime.now(timezone.utc),
    )
    db.add(rule)
    db.commit()
    db.refresh(rule)
    return _rule_item(rule)


@app.get("/api/teacher/office-hours/rules", response_model=List[OfficeHourRuleItem])
def list_teacher_office_hour_rules(
    teacher: User = Depends(get_current_teacher),
    db: Session = Depends(get_db),
):
    rules = (
        db.query(OfficeHourRule)
        .filter(OfficeHourRule.teacher_id == teacher.id)
        .order_by(OfficeHourRule.day_of_week, OfficeHourRule.start_time_local)
        .all()
    )
    return [_rule_item(rule) for rule in rules]


@app.delete("/api/teacher/office-hours/rules/{rule_id}")
def pause_office_hour_rule(
    rule_id: str,
    teacher: User = Depends(get_current_teacher),
    db: Session = Depends(get_db),
):
    """Pauses a block: it leaves the directory and stops offering slots. Booked consultations stay."""
    rule = _owned_office_hour_rule(db, teacher, rule_id)
    rule.is_active = False
    db.commit()
    return {"message": "Office-hours block paused"}


@app.get("/api/office-hours/teachers", response_model=List[OfficeHourTeacherItem])
def list_office_hour_teachers(
    _user_id: str = Depends(get_current_user_id),
    db: Session = Depends(get_db),
):
    """Every teacher with an active block, for any signed-in user."""
    rules = (
        db.query(OfficeHourRule)
        .filter(OfficeHourRule.is_active.is_(True))
        .order_by(OfficeHourRule.day_of_week, OfficeHourRule.start_time_local)
        .all()
    )
    by_teacher: Dict[str, List[OfficeHourRule]] = {}
    for rule in rules:
        by_teacher.setdefault(rule.teacher_id, []).append(rule)
    if not by_teacher:
        return []
    teachers = {
        item.id: item
        for item in db.query(User).filter(User.id.in_(list(by_teacher)), User.role == "teacher").all()
    }
    items = [
        OfficeHourTeacherItem(
            teacher_id=teacher_id,
            teacher_name=teachers[teacher_id].name,
            rules=[_rule_item(rule) for rule in by_teacher[teacher_id]],
        )
        for teacher_id in by_teacher
        if teacher_id in teachers
    ]
    return sorted(items, key=lambda item: item.teacher_name)


@app.get("/api/office-hours/teachers/{teacher_id}/slots", response_model=List[OfficeHourSlotItem])
def list_office_hour_slots(
    teacher_id: str,
    days: int = Query(14, ge=1, le=30),
    user_id: str = Depends(get_current_user_id),
    db: Session = Depends(get_db),
):
    """Upcoming 15-minute slots. Only whether a slot is taken is shown, never who booked it."""
    teacher = db.get(User, teacher_id)
    if teacher is None or teacher.role != "teacher":
        raise HTTPException(status_code=404, detail="Teacher not found")
    now = datetime.now(timezone.utc)
    tz = get_campus_timezone()
    from_day = now.astimezone(tz).date()
    rules = (
        db.query(OfficeHourRule)
        .filter(OfficeHourRule.teacher_id == teacher_id, OfficeHourRule.is_active.is_(True))
        .all()
    )
    confirmed = (
        db.query(OfficeHourBooking)
        .filter(
            OfficeHourBooking.teacher_id == teacher_id,
            OfficeHourBooking.status == "confirmed",
            OfficeHourBooking.slot_start > now,
        )
        .all()
    )
    booked = {ensure_utc(booking.slot_start): booking for booking in confirmed}
    slots: Dict[datetime, OfficeHourSlotItem] = {}
    for rule in rules:
        start = parse_local_time(rule.start_time_local)
        end = parse_local_time(rule.end_time_local)
        for slot in upcoming_slot_starts(start, end, rule.day_of_week, from_day, days, tz, now):
            if slot in slots:
                continue
            hit = booked.get(slot)
            slots[slot] = OfficeHourSlotItem(
                rule_id=rule.id,
                slot_start=slot,
                slot_end=slot_end(slot),
                location_type=rule.location_type,
                location_detail=location_detail(rule.location_type, rule.room, rule.building_name, rule.meeting_url),
                is_booked=hit is not None,
                booked_by_me=hit is not None and hit.student_id == user_id,
            )
    return [slots[key] for key in sorted(slots)]


@app.post("/api/office-hours/bookings", response_model=OfficeHourBookingItem, status_code=201)
def create_office_hour_booking(
    payload: OfficeHourBookingPayload,
    student: User = Depends(get_current_student),
    db: Session = Depends(get_db),
):
    """Any student can book an open slot with any teacher who has an active block."""
    rule = db.get(OfficeHourRule, payload.rule_id)
    if rule is None or not rule.is_active:
        raise HTTPException(status_code=404, detail="Office-hours block not found")
    now = datetime.now(timezone.utc)
    tz = get_campus_timezone()
    slot_start = ensure_utc(payload.slot_start)
    start = parse_local_time(rule.start_time_local)
    end = parse_local_time(rule.end_time_local)
    local_day = slot_start.astimezone(tz).date()
    valid_starts = slot_starts_for_day(start, end, local_day, tz) if local_day.weekday() == rule.day_of_week else []
    if slot_start not in valid_starts:
        raise HTTPException(status_code=422, detail="That start time is not a 15-minute slot in this block")
    if slot_start <= now:
        raise HTTPException(status_code=422, detail="That slot has already started or passed")
    if _confirmed_booking_at(db, slot_start, teacher_id=rule.teacher_id) is not None:
        raise HTTPException(status_code=409, detail="Slot already booked")
    if _confirmed_booking_at(db, slot_start, student_id=student.id) is not None:
        raise HTTPException(status_code=409, detail="You already have a consultation at this time")
    booking = OfficeHourBooking(
        id=str(uuid.uuid4()),
        rule_id=rule.id,
        teacher_id=rule.teacher_id,
        student_id=student.id,
        slot_start=slot_start,
        slot_end=slot_end(slot_start),
        location_type=rule.location_type,
        location_detail=location_detail(rule.location_type, rule.room, rule.building_name, rule.meeting_url),
        agenda_note=payload.agenda_note,
        status="confirmed",
        created_at=now,
    )
    db.add(booking)
    try:
        db.commit()
    except IntegrityError:
        # The partial unique indexes are the real guarantee. This only turns a race into a clear message.
        db.rollback()
        if _confirmed_booking_at(db, slot_start, teacher_id=rule.teacher_id) is not None:
            raise HTTPException(status_code=409, detail="Slot already booked")
        raise HTTPException(status_code=409, detail="You already have a consultation at this time")
    db.refresh(booking)
    _notify_office_hour(booking)
    return _booking_item(db, booking)


@app.get("/api/office-hours/my-bookings", response_model=List[OfficeHourBookingItem])
def list_my_office_hour_bookings(
    user_id: str = Depends(get_current_user_id),
    db: Session = Depends(get_db),
):
    """Upcoming confirmed consultations, plus cancellations from the last 14 days, for teachers and students."""
    now = datetime.now(timezone.utc)
    cutoff = now - timedelta(days=14)
    rows = (
        db.query(OfficeHourBooking)
        .filter(or_(OfficeHourBooking.teacher_id == user_id, OfficeHourBooking.student_id == user_id))
        .order_by(OfficeHourBooking.slot_start)
        .all()
    )
    visible = [
        booking
        for booking in rows
        if (booking.status == "confirmed" and ensure_utc(booking.slot_end) >= now)
        or (booking.status == "cancelled" and ensure_utc(booking.slot_start) >= cutoff)
    ]
    return [_booking_item(db, booking) for booking in visible]


@app.post("/api/office-hours/bookings/{booking_id}/cancel", response_model=OfficeHourBookingItem)
def cancel_office_hour_booking(
    booking_id: str,
    payload: OfficeHourCancelPayload,
    user_id: str = Depends(get_current_user_id),
    db: Session = Depends(get_db),
):
    """Either participant can cancel before the slot starts. The other party is notified over the user channel."""
    booking = _participant_booking(db, booking_id, user_id)
    if booking.status != "confirmed":
        raise HTTPException(status_code=409, detail="This consultation is already cancelled")
    if ensure_utc(booking.slot_start) <= datetime.now(timezone.utc):
        raise HTTPException(status_code=409, detail="This consultation has already started")
    booking.status = "cancelled"
    booking.cancelled_by = "teacher" if user_id == booking.teacher_id else "student"
    booking.cancellation_reason = (payload.reason or "").strip() or None
    db.commit()
    db.refresh(booking)
    _notify_office_hour(booking)
    return _booking_item(db, booking)


@app.post("/api/office-hours/bookings/{booking_id}/invite-token", response_model=DownloadTokenResponse)
def create_office_hour_invite_token(
    booking_id: str,
    user_id: str = Depends(get_current_user_id),
    db: Session = Depends(get_db),
):
    """A 5-minute link to the .ics invite, for calendar apps that cannot send a Bearer header."""
    booking = _participant_booking(db, booking_id, user_id)
    token = make_download_token(booking.id, user_id)
    return DownloadTokenResponse(url=f"/api/office-hours/bookings/{booking.id}/invite.ics?dl={token}")


@app.get("/api/office-hours/bookings/{booking_id}/invite.ics")
def download_office_hour_invite(
    booking_id: str,
    dl: Optional[str] = Query(None),
    authorization: Optional[str] = Header(None),
    db: Session = Depends(get_db),
):
    """A single-event calendar invite. Auth is a Bearer header or a `?dl=` grant. Only the two participants get it."""
    if dl is not None:
        grant_user_id = verify_download_token(dl, booking_id)
        if grant_user_id is None:
            raise HTTPException(status_code=401, detail="Invite link is invalid or has expired")
        user_id = grant_user_id
    else:
        user_id = get_current_user_id(authorization, db)
    booking = _participant_booking(db, booking_id, user_id)
    teacher, student = _office_hour_participants(db, booking)
    ics = build_booking_ics(
        booking_id=booking.id,
        slot_start=ensure_utc(booking.slot_start),
        teacher_name=teacher.name if teacher else "",
        student_name=student.name if student else "",
        location=booking.location_detail,
        agenda=booking.agenda_note,
        cancelled=booking.status == "cancelled",
        now=datetime.now(timezone.utc),
    )
    return Response(
        content=ics,
        media_type="text/calendar; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="consultatii-{booking.id}.ics"'},
    )


# ---------------------------------------------------------------------------
# Live calendar subscription (feature 15)
# ---------------------------------------------------------------------------

CALENDAR_PAST_DAYS = 14
CALENDAR_FUTURE_DAYS = 180
CALENDAR_CANCELLED_DAYS = 14


def _calendar_window(now: datetime) -> Tuple[datetime, datetime]:
    """The feed spans 14 days back and 180 days ahead, so one subscription covers the rest of the term."""
    return now - timedelta(days=CALENDAR_PAST_DAYS), now + timedelta(days=CALENDAR_FUTURE_DAYS)


def get_or_create_calendar_token(db: Session, user: User) -> str:
    """The secret in a feed URL. It is separate from the login UUID, so a shared URL never grants API access."""
    if not user.calendar_token:
        user.calendar_token = secrets.token_urlsafe(32)
        db.commit()
        db.refresh(user)
    return user.calendar_token


def _calendar_token_response(request: Request, token: str) -> CalendarTokenResponse:
    base = (os.getenv("PUBLIC_API_BASE_URL") or "").strip().rstrip("/") or str(request.base_url).rstrip("/")
    feed_url = f"{base}/api/calendar/{token}.ics"
    return CalendarTokenResponse(
        calendar_token=token,
        feed_url=feed_url,
        webcal_url=re.sub(r"^https?://", "webcal://", feed_url),
    )


def _calendar_user(db: Session, user_id: str) -> User:
    user: Optional[User] = db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail=f"User '{user_id}' not found")
    return user


@app.get("/api/calendar/token", response_model=CalendarTokenResponse)
def get_calendar_token(
    request: Request,
    user_id: str = Depends(get_current_user_id),
    db: Session = Depends(get_db),
):
    user = _calendar_user(db, user_id)
    return _calendar_token_response(request, get_or_create_calendar_token(db, user))


@app.post("/api/calendar/token/rotate", response_model=CalendarTokenResponse)
def rotate_calendar_token(
    request: Request,
    user_id: str = Depends(get_current_user_id),
    db: Session = Depends(get_db),
):
    """Issues a new token. The previous feed URL returns 404 from now on."""
    user = _calendar_user(db, user_id)
    user.calendar_token = secrets.token_urlsafe(32)
    db.commit()
    db.refresh(user)
    return _calendar_token_response(request, user.calendar_token)


def _join_lines(lines: List[Optional[str]]) -> str:
    return "\n".join(line for line in lines if line)


def _class_calendar_event(
    db: Session,
    session: ClassSession,
    now: datetime,
    sibling_ids: List[str],
    teams_cache: Dict[str, List[TeamsChannel]],
    groups: Optional[str] = None,
) -> CalendarEvent:
    """One VEVENT for a class. Room moves, delays and cancellations come from the effective values (feature 05)."""
    state = effective_state(db, session, sibling_ids)
    start, end = effective_times(session, state)
    overrides = active_overrides(db, sibling_ids)
    teams = _resolve_teams_for_session(db, session, teams_cache)
    scheduled_room = (session.room or "").strip() or None
    class_type = session.class_type.strip() if session.class_type and session.class_type.strip() else None
    newest_note = overrides[-1].message if overrides else None
    return CalendarEvent(
        uid=f"class-{min(sibling_ids)}@unitrack.local",
        summary=f"[CANCELLED] {session.subject}" if state.is_cancelled else session.subject,
        start=start,
        end=end,
        dtstamp=now,
        location=" - ".join(part for part in [state.room, state.building_name] if part),
        description=_join_lines(
            [
                f"Groups: {groups}" if groups else None,
                f"[Delayed +{state.delay_minutes}m]" if state.delay_minutes else None,
                f"Room moved from {scheduled_room}"
                if state.room and scheduled_room and state.room != scheduled_room
                else None,
                f"Teacher note: {newest_note}" if newest_note else None,
                f"Teams code: {teams.team_code}" if teams and teams.team_code else None,
                f"Teams channel: {teams.channel_url}" if teams and teams.channel_url else None,
            ]
        ),
        categories=class_type,
        cancelled=state.is_cancelled,
        sequence=len(overrides),
        last_modified=ensure_utc(overrides[-1].created_at) if overrides else None,
    )


def _exam_calendar_event(exam: ExamSession, now: datetime, room_for_me: Optional[str] = None) -> CalendarEvent:
    """Exams carry no revision counter, so SEQUENCE stays 0. Calendar apps re-read the full feed."""
    splits = exam.seat_splits or []
    return CalendarEvent(
        uid=f"exam-{exam.id}@unitrack.local",
        summary=f"[{exam.exam_type}] {exam.subject}",
        start=ensure_utc(exam.start_time),
        end=ensure_utc(exam.end_time),
        dtstamp=now,
        location=" - ".join(part for part in [room_for_me or exam.primary_room, exam.building_name] if part),
        description=_join_lines(
            [
                f"Type: {exam.exam_type}",
                f"Scope: {exam.target_scope}",
                *[f"Seats {split['label']}: {split['room']}" for split in splits],
                exam.seat_split_note,
            ]
        ),
        last_modified=ensure_utc(exam.created_at),
        alarms=["-P1D", "-PT2H"],
    )


def _office_hour_calendar_events(db: Session, user: User, now: datetime) -> List[CalendarEvent]:
    """Confirmed consultations in the window, plus cancellations from the last 14 days, for teachers and students."""
    window_start, window_end = _calendar_window(now)
    cancelled_since = now - timedelta(days=CALENDAR_CANCELLED_DAYS)
    rows = (
        db.query(OfficeHourBooking)
        .filter(
            or_(OfficeHourBooking.teacher_id == user.id, OfficeHourBooking.student_id == user.id),
            OfficeHourBooking.slot_end >= window_start,
            OfficeHourBooking.slot_start < window_end,
        )
        .order_by(OfficeHourBooking.slot_start)
        .all()
    )
    events: List[CalendarEvent] = []
    for booking in rows:
        cancelled = booking.status != "confirmed"
        if cancelled and ensure_utc(booking.slot_start) < cancelled_since:
            continue
        teacher, student = _office_hour_participants(db, booking)
        counterpart = student if user.id == booking.teacher_id else teacher
        name = counterpart.name if counterpart else "Unknown"
        events.append(
            CalendarEvent(
                uid=f"officehour-{booking.id}@unitrack.local",
                summary=f"[CANCELLED] Office Hours: {name}" if cancelled else f"Office Hours: {name}",
                start=ensure_utc(booking.slot_start),
                end=ensure_utc(booking.slot_end),
                dtstamp=now,
                location=booking.location_detail,
                description=_join_lines(
                    [
                        f"Agenda: {booking.agenda_note}",
                        f"Cancelled by {booking.cancelled_by}" if cancelled and booking.cancelled_by else None,
                        f"Reason: {booking.cancellation_reason}" if cancelled and booking.cancellation_reason else None,
                    ]
                ),
                cancelled=cancelled,
                # A cancelled booking bumps SEQUENCE so clients that stored the confirmed event accept the change.
                sequence=1 if cancelled else 0,
                alarms=[] if cancelled else ["-PT15M"],
            )
        )
    return events


def _student_calendar_events(db: Session, user: User, now: datetime) -> List[CalendarEvent]:
    window_start, window_end = _calendar_window(now)
    events: List[CalendarEvent] = []
    if user.group:
        ensure_year_code_loaded(db, user.group)
        sessions: List[ClassSession] = (
            _student_sessions_query(db, user)
            .filter(ClassSession.end_time >= window_start, ClassSession.start_time < window_end)
            .order_by(ClassSession.start_time)
            .all()
        )
        teams_cache: Dict[str, List[TeamsChannel]] = {}
        seen: Set[str] = set()
        for session in sessions:
            # Subgroup rows of one lecture share a canonical id, so they collapse into one event.
            sibling_ids = get_sibling_session_ids(db, session)
            if sibling_ids[0] in seen:
                continue
            seen.add(sibling_ids[0])
            events.append(_class_calendar_event(db, session, now, sibling_ids, teams_cache))

        pinned_keys = {subject_key(name) for name in _pinned_subjects(db, user)}
        optional_keys = {subject_key(name) for name in (user.optionals or []) if name and name.strip()}
        components = parse_group_components(user.group)
        exams = (
            db.query(ExamSession)
            .filter(ExamSession.end_time >= window_start, ExamSession.start_time < window_end)
            .order_by(ExamSession.start_time)
            .all()
        )
        for exam in exams:
            if not (_is_pinned_retake(exam, pinned_keys) or _exam_is_for_student(exam, user, optional_keys)):
                continue
            room = resolve_seat(
                list(exam.seat_splits or []),
                user.group,
                components.get("base_group", ""),
                components.get("year_code"),
            )
            events.append(_exam_calendar_event(exam, now, room))

    events.extend(_office_hour_calendar_events(db, user, now))
    return events


def _teacher_calendar_events(db: Session, user: User, now: datetime) -> List[CalendarEvent]:
    window_start, window_end = _calendar_window(now)
    events: List[CalendarEvent] = []

    candidates: List[ClassSession] = (
        db.query(ClassSession)
        .filter(ClassSession.end_time >= window_start, ClassSession.start_time < window_end)
        .order_by(ClassSession.start_time)
        .all()
    )
    # Sibling rows of one lecture collapse into one event, labelled with every group that attends it.
    lectures: Dict[str, Tuple[List[str], List[ClassSession]]] = {}
    for session in candidates:
        if not _is_teacher_assigned_to_class(user, session):
            continue
        siblings = get_sibling_session_ids(db, session)
        lectures.setdefault(siblings[0], (siblings, []))[1].append(session)

    teams_cache: Dict[str, List[TeamsChannel]] = {}
    for key, (siblings, rows) in lectures.items():
        representative = next((s for s in rows if s.id == key), rows[0])
        groups = sorted({s.required_group.strip() for s in rows if s.required_group and s.required_group.strip()})
        events.append(
            _class_calendar_event(
                db, representative, now, siblings, teams_cache, groups=", ".join(groups) or None
            )
        )

    taught = _taught_subject_keys(db, user)
    exams = (
        db.query(ExamSession)
        .filter(ExamSession.end_time >= window_start, ExamSession.start_time < window_end)
        .order_by(ExamSession.start_time)
        .all()
    )
    for exam in exams:
        if exam.teacher_id == user.id or subject_key(exam.subject) in taught:
            events.append(_exam_calendar_event(exam, now))

    events.extend(_office_hour_calendar_events(db, user, now))
    return events


@app.get("/api/calendar/{feed_token}.ics")
def get_calendar_feed(feed_token: str, db: Session = Depends(get_db)):
    """The live feed. Authenticated only by the unguessable token in the URL, so calendar apps can poll it without headers."""
    user: Optional[User] = db.query(User).filter(User.calendar_token == feed_token).first()
    if user is None:
        raise HTTPException(status_code=404, detail="Calendar feed not found")
    now = datetime.now(timezone.utc)
    if user.role == "teacher":
        events = _teacher_calendar_events(db, user, now)
    else:
        events = _student_calendar_events(db, user, now)
    return Response(
        content=build_calendar(f"UniTrack Schedule ({user.name})", events),
        media_type="text/calendar; charset=utf-8",
        headers={
            "Content-Disposition": 'inline; filename="unitrack-schedule.ics"',
            "Cache-Control": "no-cache, max-age=300",
        },
    )


@app.websocket("/ws/user")
async def ws_user(
    websocket: WebSocket,
    db: Session = Depends(get_db),
):
    token = await read_auth_token(websocket)
    user: Optional[User] = _session_user(db, token) if token else None
    db.close()  # release the connection now; the socket can stay open for hours
    if user is None:
        await reject(websocket, UNAUTHORIZED_CODE)
        return

    ws_manager.register_user(user.id, websocket)
    try:
        await answer_control_frames(websocket)
    finally:
        ws_manager.unregister(websocket)


@app.websocket("/ws/session/{class_id}")
async def ws_session(
    websocket: WebSocket,
    class_id: str,
    db: Session = Depends(get_db),
):
    token = await read_auth_token(websocket)
    user: Optional[User] = _session_user(db, token) if token else None
    if user is None:
        db.close()
        await reject(websocket, UNAUTHORIZED_CODE)
        return

    session: Optional[ClassSession] = db.get(ClassSession, class_id)
    if session is None:
        allowed = False
    elif user.role == "teacher":
        allowed = _is_teacher_assigned_to_class(user, session)
    else:
        # A visiting student (feature 09) has an attendance record for this lab, so they may follow its queue live.
        allowed = _student_matches_session(user, session) or (
            session is not None and _can_view_queue(db, user, session)
        )
    canonical = canonical_session_id(db, session) if allowed and session is not None else None
    db.close()

    if canonical is None:
        await reject(websocket, FORBIDDEN_CODE, "Forbidden")
        return

    ws_manager.register_session(canonical, websocket)
    try:
        await answer_control_frames(websocket)
    finally:
        ws_manager.unregister(websocket)
