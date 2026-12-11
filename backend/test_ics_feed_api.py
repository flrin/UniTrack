import os
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from database import Base, get_db
from main import _add_missing_columns, app
from models import (
    AttendanceRecord,
    Classroom,
    ClassSession,
    ExamSession,
    OfficeHourBooking,
    SessionBroadcast,
    StudentPinnedRetake,
    TeamsChannel,
    User,
)

from auth_support import bearer_value

STUDENT = {"Authorization": bearer_value("student-1")}  # group 933/1, elects "Algoritmi"
TEACHER = {"Authorization": bearer_value("teacher-1")}  # Grigoreta Cojocar
OTHER_TEACHER = {"Authorization": bearer_value("teacher-2")}  # Ion Popescu


def _at(days, hour, minute=0):
    """A UTC time relative to today, so the feed window always covers it."""
    base = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
    return base + timedelta(days=days, hours=hour, minutes=minute)


def _stamp(value):
    return value.strftime("%Y%m%dT%H%M%SZ")


def _unfold(body):
    """Undoes RFC 5545 line folding so assertions see whole content lines."""
    return body.replace("\r\n ", "")


def _events(body):
    events, current, alarm = [], None, None
    for line in _unfold(body).split("\r\n"):
        if not line:
            continue
        if line == "BEGIN:VEVENT":
            current = {"ALARMS": []}
        elif line == "END:VEVENT":
            events.append(current)
            current = None
        elif line == "BEGIN:VALARM":
            alarm = {}
        elif line == "END:VALARM":
            current["ALARMS"].append(alarm)
            alarm = None
        elif current is not None:
            key, _, value = line.partition(":")
            if alarm is not None:
                alarm[key] = value
            else:
                current[key] = value
    return events


def _event(body, uid):
    matches = [event for event in _events(body) if event.get("UID") == uid]
    assert len(matches) == 1, f"expected one event {uid}, found {len(matches)}"
    return matches[0]


def _session(session_id, subject, start, end, required_group, room, teacher_name, class_type="Laborator", is_optional=False, frequency=""):
    return ClassSession(
        id=session_id,
        subject=subject,
        start_time=start,
        end_time=end,
        building_name="Univ Dimitrie Cantemir",
        target_lat=46.7729,
        target_lng=23.6213,
        radius_meters=100.0,
        required_group=required_group,
        is_optional=is_optional,
        room=room,
        teacher_name=teacher_name,
        frequency=frequency,
        class_type=class_type,
    )


def _engine():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    return engine


class CalendarApiBase(unittest.TestCase):
    def setUp(self):
        self.engine = _engine()
        self.SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=self.engine)

        def override_get_db():
            db = self.SessionLocal()
            try:
                yield db
            finally:
                db.close()

        app.dependency_overrides[get_db] = override_get_db
        self.client = TestClient(app)
        self.year_patch = patch("main.ensure_year_code_loaded", return_value=None)
        self.year_patch.start()

        now = datetime.now(timezone.utc)
        self.add(
            User(id="teacher-1", name="Grigoreta Cojocar", role="teacher", group="", optionals=[]),
            User(id="teacher-2", name="Ion Popescu", role="teacher", group="", optionals=[]),
            User(id="student-1", name="Alice Doe", role="student", group="933/1", optionals=["Algoritmi"]),
            User(id="student-2", name="Bob Roe", role="student", group="933/2", optionals=[]),
            Classroom(room_code="DC508", building_name="Univ Dimitrie Cantemir", building_group="DC",
                      target_lat=46.7729, target_lng=23.6213),
            Classroom(room_code="D101", building_name="Univ Dimitrie Cantemir, etaj 1", building_group="DC",
                      target_lat=46.7725, target_lng=23.6210),
            # Own lab, a lab for another group, a chosen elective, and an elective the student did not pick.
            _session("s-own", "Baze de date", _at(2, 8), _at(2, 10), "933/1", "DC508", "Grigoreta Cojocar"),
            _session("s-other", "Retele", _at(2, 8), _at(2, 10), "934/1", "DC508", "Ion Popescu"),
            _session("s-elective", "Algoritmi", _at(3, 8), _at(3, 10), "optional", "DC508", "Ion Popescu",
                     class_type="Curs", is_optional=True),
            _session("s-unpicked", "Logica", _at(3, 12), _at(3, 14), "optional", "DC508", "Ion Popescu",
                     class_type="Curs", is_optional=True),
            _session("s-cancel", "Sisteme", _at(4, 8), _at(4, 10), "933/1", "DC508", "Grigoreta Cojocar"),
            _session("s-delay", "Compilatoare", _at(4, 12), _at(4, 14), "933/1", "DC508", "Grigoreta Cojocar"),
            _session("s-room", "Proiectare", _at(5, 8), _at(5, 10), "933/1", "DC508", "Grigoreta Cojocar"),
            _session("s-visit", "Vizita", _at(5, 12), _at(5, 14), "934/1", "DC508", "Ion Popescu"),
            TeamsChannel(id="t-bd", teacher_id="teacher-1", subject="Baze de date", class_type="",
                         required_group="", team_code="abc123", channel_url="https://teams.example/join"),
        )

    def tearDown(self):
        self.year_patch.stop()
        app.dependency_overrides.clear()

    def add(self, *rows):
        db = self.SessionLocal()
        try:
            db.add_all(rows)
            db.commit()
        finally:
            db.close()

    def token_for(self, headers):
        return self.client.get("/api/calendar/token", headers=headers).json()["calendar_token"]

    def feed_for(self, headers):
        response = self.client.get(f"/api/calendar/{self.token_for(headers)}.ics")
        self.assertEqual(response.status_code, 200)
        return response.text


class CalendarTokenTests(CalendarApiBase):
    def test_token_is_separate_from_the_login_id(self):
        body = self.client.get("/api/calendar/token", headers=STUDENT).json()
        self.assertNotEqual(body["calendar_token"], "student-1")
        self.assertTrue(body["feed_url"].endswith(f"/api/calendar/{body['calendar_token']}.ics"))
        self.assertTrue(body["webcal_url"].startswith("webcal://"))
        again = self.client.get("/api/calendar/token", headers=STUDENT).json()
        self.assertEqual(again["calendar_token"], body["calendar_token"])

    def test_public_base_url_overrides_the_request_host(self):
        with patch.dict(os.environ, {"PUBLIC_API_BASE_URL": "https://unitrack.example/"}):
            body = self.client.get("/api/calendar/token", headers=STUDENT).json()
        self.assertTrue(body["feed_url"].startswith("https://unitrack.example/api/calendar/"))
        self.assertTrue(body["webcal_url"].startswith("webcal://unitrack.example/api/calendar/"))

    def test_token_endpoints_need_a_login(self):
        self.assertEqual(self.client.get("/api/calendar/token").status_code, 401)
        self.assertEqual(self.client.post("/api/calendar/token/rotate").status_code, 401)

    def test_rotating_revokes_the_old_feed(self):
        old = self.client.get("/api/calendar/token", headers=STUDENT).json()["calendar_token"]
        self.assertEqual(self.client.get(f"/api/calendar/{old}.ics").status_code, 200)
        new = self.client.post("/api/calendar/token/rotate", headers=STUDENT).json()["calendar_token"]
        self.assertNotEqual(new, old)
        self.assertEqual(self.client.get(f"/api/calendar/{old}.ics").status_code, 404)
        self.assertEqual(self.client.get(f"/api/calendar/{new}.ics").status_code, 200)

    def test_feed_needs_no_login_header_and_has_calendar_headers(self):
        token = self.token_for(STUDENT)
        response = self.client.get(f"/api/calendar/{token}.ics")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["content-type"], "text/calendar; charset=utf-8")
        self.assertIn('filename="unitrack-schedule.ics"', response.headers["content-disposition"])
        self.assertTrue(response.text.startswith("BEGIN:VCALENDAR\r\n"))
        self.assertTrue(response.text.endswith("END:VCALENDAR\r\n"))
        self.assertIn("PRODID:-//UniTrack//UBB CS Schedule Feed//EN", response.text)

    def test_unknown_token_is_not_found(self):
        self.assertEqual(self.client.get("/api/calendar/not-a-real-token.ics").status_code, 404)


class StudentFeedTests(CalendarApiBase):
    def test_lists_own_classes_and_chosen_electives_only(self):
        body = self.feed_for(STUDENT)
        self.assertIn("UID:class-s-own@unitrack.local", body)
        self.assertIn("UID:class-s-elective@unitrack.local", body)
        self.assertNotIn("Retele", body)
        self.assertNotIn("Logica", body)

    def test_teams_details_are_in_the_description(self):
        event = _event(self.feed_for(STUDENT), "class-s-own@unitrack.local")
        self.assertIn("Teams code: abc123", event["DESCRIPTION"])
        self.assertIn("Teams channel: https://teams.example/join", event["DESCRIPTION"])

    def test_visiting_lab_is_not_in_the_home_feed(self):
        self.add(AttendanceRecord(id="visit-1", user_id="student-1", class_session_id="s-visit",
                                  status="Pending", is_makeup_visit=True))
        self.assertNotIn("Vizita", self.feed_for(STUDENT))

    def test_cancelled_delayed_and_moved_classes(self):
        original_start = _at(4, 12)
        self.add(
            SessionBroadcast(id="b-cancel", class_session_id="s-cancel", teacher_id="teacher-1",
                             category="cancelled", message="Cancelled today", apply_schedule_override=True,
                             is_cancelled=True, created_at=datetime.now(timezone.utc), is_deleted=False),
            SessionBroadcast(id="b-delay", class_session_id="s-delay", teacher_id="teacher-1",
                             category="delayed_start", message="Late start", apply_schedule_override=True,
                             delay_minutes=15, created_at=datetime.now(timezone.utc), is_deleted=False),
            SessionBroadcast(id="b-room", class_session_id="s-room", teacher_id="teacher-1",
                             category="room_change", message="Room, not hall; bring ID\nLate",
                             apply_schedule_override=True, new_room="D101",
                             created_at=datetime.now(timezone.utc), is_deleted=False),
        )
        body = self.feed_for(STUDENT)

        cancelled = _event(body, "class-s-cancel@unitrack.local")
        self.assertEqual(cancelled["STATUS"], "CANCELLED")
        self.assertEqual(cancelled["SUMMARY"], "[CANCELLED] Sisteme")
        self.assertEqual(cancelled["SEQUENCE"], "1")

        delayed = _event(body, "class-s-delay@unitrack.local")
        self.assertEqual(delayed["DTSTART"], _stamp(original_start + timedelta(minutes=15)))
        self.assertEqual(delayed["DTEND"], _stamp(_at(4, 14) + timedelta(minutes=15)))
        self.assertIn("[Delayed +15m]", delayed["DESCRIPTION"])

        moved = _event(body, "class-s-room@unitrack.local")
        self.assertIn("D101", moved["LOCATION"])
        self.assertIn("Teacher note: Room\\, not hall\\; bring ID\\nLate", moved["DESCRIPTION"])

    def test_exam_for_my_group_with_alarms(self):
        self.add(
            ExamSession(id="e-exam", teacher_id="teacher-1", subject="Baze de date", exam_type="Exam",
                        target_scope="933", start_time=_at(6, 8), end_time=_at(6, 10), primary_room="DC508",
                        building_name="Univ Dimitrie Cantemir",
                        seat_splits=[{"label": "933 (A-M)", "room": "DC508"}], seat_split_note="Bring ID",
                        created_at=datetime.now(timezone.utc)),
            ExamSession(id="e-retake", teacher_id="teacher-1", subject="Logica", exam_type="Retake",
                        target_scope="retake_pool", start_time=_at(7, 8), end_time=_at(7, 10),
                        primary_room="DC508", building_name="Univ Dimitrie Cantemir", seat_splits=[],
                        created_at=datetime.now(timezone.utc)),
        )
        body = self.feed_for(STUDENT)
        exam = _event(body, "exam-e-exam@unitrack.local")
        self.assertEqual(exam["SUMMARY"], "[Exam] Baze de date")
        self.assertEqual([alarm["TRIGGER"] for alarm in exam["ALARMS"]], ["-P1D", "-PT2H"])
        self.assertIn("Seats 933 (A-M): DC508", exam["DESCRIPTION"])
        self.assertNotIn("exam-e-retake@unitrack.local", body)

    def test_pinned_retake_is_added(self):
        self.add(
            ExamSession(id="e-retake", teacher_id="teacher-1", subject="Logica", exam_type="Retake",
                        target_scope="retake_pool", start_time=_at(7, 8), end_time=_at(7, 10),
                        primary_room="DC508", building_name="Univ Dimitrie Cantemir", seat_splits=[],
                        created_at=datetime.now(timezone.utc)),
            StudentPinnedRetake(id="pin-1", student_id="student-1", subject="Logica",
                                pinned_at=datetime.now(timezone.utc)),
        )
        self.assertIn("UID:exam-e-retake@unitrack.local", self.feed_for(STUDENT))

    def test_office_hours_confirmed_and_recently_cancelled(self):
        now = datetime.now(timezone.utc)
        self.add(
            OfficeHourBooking(id="ob-1", rule_id=None, teacher_id="teacher-1", student_id="student-1",
                              slot_start=_at(8, 14), slot_end=_at(8, 14, 15), location_type="in_person",
                              location_detail="DC508 (Univ Dimitrie Cantemir)",
                              agenda_note="Thesis chapter 2 feedback", status="confirmed", created_at=now),
            OfficeHourBooking(id="ob-2", rule_id=None, teacher_id="teacher-1", student_id="student-1",
                              slot_start=_at(-2, 14), slot_end=_at(-2, 14, 15), location_type="in_person",
                              location_detail="DC508 (Univ Dimitrie Cantemir)", agenda_note="Old question",
                              status="cancelled", cancelled_by="teacher", cancellation_reason="Moved",
                              created_at=now),
        )
        body = self.feed_for(STUDENT)
        confirmed = _event(body, "officehour-ob-1@unitrack.local")
        self.assertEqual(confirmed["SUMMARY"], "Office Hours: Grigoreta Cojocar")
        self.assertEqual(confirmed["STATUS"], "CONFIRMED")
        self.assertEqual(confirmed["DESCRIPTION"], "Agenda: Thesis chapter 2 feedback")
        self.assertEqual([alarm["TRIGGER"] for alarm in confirmed["ALARMS"]], ["-PT15M"])

        cancelled = _event(body, "officehour-ob-2@unitrack.local")
        self.assertEqual(cancelled["STATUS"], "CANCELLED")
        self.assertEqual(cancelled["SEQUENCE"], "1")
        self.assertEqual(cancelled["ALARMS"], [])

    def test_text_values_are_escaped(self):
        self.add(
            SessionBroadcast(id="b-room-2", class_session_id="s-room", teacher_id="teacher-1",
                             category="room_change", message="a, b; c\nd", apply_schedule_override=True,
                             new_room="D101", created_at=datetime.now(timezone.utc), is_deleted=False),
        )
        body = self.feed_for(STUDENT)
        self.assertIn("Teacher note: a\\, b\\; c\\nd", _unfold(body))
        for line in body.split("\r\n"):
            self.assertLessEqual(len(line), 75)


class TeacherFeedTests(CalendarApiBase):
    def test_consolidates_lecture_groups_into_one_event(self):
        self.add(
            _session("c-933", "Analiza", _at(9, 8), _at(9, 10), "933/1", "DC508", "Grigoreta Cojocar",
                     class_type="Curs"),
            _session("c-934", "Analiza", _at(9, 8), _at(9, 10), "934/1", "DC508", "Grigoreta Cojocar",
                     class_type="Curs"),
        )
        body = self.feed_for(TEACHER)
        analysis = [event for event in _events(body) if event.get("SUMMARY") == "Analiza"]
        self.assertEqual(len(analysis), 1)
        self.assertEqual(analysis[0]["UID"], "class-c-933@unitrack.local")
        self.assertIn("Groups: 933/1\\, 934/1", analysis[0]["DESCRIPTION"])

    def test_includes_created_exams_and_consultations(self):
        now = datetime.now(timezone.utc)
        self.add(
            ExamSession(id="e-taught", teacher_id="teacher-1", subject="Baze de date", exam_type="Colocviu",
                        target_scope="933", start_time=_at(6, 8), end_time=_at(6, 10), primary_room="DC508",
                        building_name="Univ Dimitrie Cantemir", seat_splits=[], created_at=now),
            OfficeHourBooking(id="ob-t", rule_id=None, teacher_id="teacher-1", student_id="student-1",
                              slot_start=_at(8, 14), slot_end=_at(8, 14, 15), location_type="in_person",
                              location_detail="DC508 (Univ Dimitrie Cantemir)", agenda_note="Thesis",
                              status="confirmed", created_at=now),
        )
        body = self.feed_for(TEACHER)
        self.assertIn("UID:exam-e-taught@unitrack.local", body)
        self.assertEqual(_event(body, "officehour-ob-t@unitrack.local")["SUMMARY"], "Office Hours: Alice Doe")

    def test_other_teacher_does_not_get_these_classes(self):
        body = self.feed_for(OTHER_TEACHER)
        self.assertNotIn("UID:class-s-own@unitrack.local", body)
        self.assertIn("UID:class-s-other@unitrack.local", body)


class CalendarMigrationTests(unittest.TestCase):
    def test_adds_the_token_column_to_an_existing_users_table(self):
        engine = create_engine(
            "sqlite:///:memory:",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        with engine.begin() as connection:
            connection.execute(
                text('CREATE TABLE users (id VARCHAR PRIMARY KEY, name VARCHAR NOT NULL, role VARCHAR NOT NULL, "group" VARCHAR, optionals JSON)')
            )
            connection.execute(
                text("CREATE TABLE attendance_records (id VARCHAR PRIMARY KEY, is_makeup_visit BOOLEAN NOT NULL DEFAULT 0)")
            )
        with patch("main.engine", engine):
            _add_missing_columns()
            _add_missing_columns()  # a second startup changes nothing
        self.assertIn("calendar_token", {column["name"] for column in inspect(engine).get_columns("users")})
        with engine.connect() as connection:
            indexes = connection.execute(text("PRAGMA index_list('users')")).fetchall()
        self.assertTrue(any(row[1] == "ix_users_calendar_token" and row[2] == 1 for row in indexes))


if __name__ == "__main__":
    unittest.main()
