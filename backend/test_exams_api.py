import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch
from urllib.parse import quote

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from database import Base, get_db
from exams import is_valid_scope, resolve_seat, seconds_until, split_tokens
from main import app
from models import AttendanceRecord, Classroom, ClassSession, User
from utils import parse_group_components
from auth_support import bearer_value

TEACHER = {"Authorization": bearer_value("teacher-1")}  # teaches Baze de date and Programare web
OTHER_TEACHER = {"Authorization": bearer_value("teacher-2")}  # teaches Arta only
ALICE = {"Authorization": bearer_value("student-1")}  # 933/1
BOB = {"Authorization": bearer_value("student-2")}  # 933/2
CAROL = {"Authorization": bearer_value("student-3")}  # 934/1

SUBJECT = "Baze de date"
RETAKE_SUBJECT = "Programare web"


def _session(session_id, subject, teacher_name, now):
    return ClassSession(
        id=session_id,
        subject=subject,
        start_time=now - timedelta(minutes=30),
        end_time=now + timedelta(minutes=90),
        building_name="Univ Dimitrie Cantemir",
        target_lat=46.7729,
        target_lng=23.6213,
        radius_meters=100.0,
        required_group="933/1",
        is_optional=False,
        room="DC508",
        teacher_name=teacher_name,
        frequency="",
        class_type="Curs",
    )


class SeatRulesTests(unittest.TestCase):
    def test_a_scope_is_a_group_base_range_year_code_or_a_keyword(self):
        for scope in ("933", "933/1", "931-932", "IE3", "MIMDS3", "optional", "retake_pool"):
            self.assertTrue(is_valid_scope(scope), scope)
        for scope in ("", "bad scope!", "933/3", "DROP TABLE"):
            self.assertFalse(is_valid_scope(scope), scope)

    def test_notes_in_parentheses_do_not_change_the_tokens(self):
        self.assertEqual(split_tokens("931-932 (A-M), 933/1"), ["931-932", "933/1"])

    def test_exact_group_beats_base_group_which_beats_range(self):
        splits = [
            {"label": "931-933", "room": "C310"},
            {"label": "933", "room": "DC508"},
            {"label": "933/1", "room": "A101"},
        ]
        self.assertEqual(resolve_seat(splits, "933/1", "933", None), "A101")
        self.assertEqual(resolve_seat(splits, "933/2", "933", None), "DC508")
        self.assertEqual(resolve_seat(splits[:1], "931/2", "931", None), "C310")

    def test_year_code_and_no_match(self):
        year = parse_group_components("933/1")["year_code"]
        splits = [{"label": year, "room": "B204"}]
        self.assertEqual(resolve_seat(splits, "933/1", "933", year), "B204")
        self.assertIsNone(resolve_seat(splits, "934/1", "934", "NOPE9"))
        self.assertIsNone(resolve_seat([], "933/1", "933", year))

    def test_countdown_never_goes_negative(self):
        self.assertEqual(seconds_until(10_000, 4_000), 6)
        self.assertEqual(seconds_until(4_000, 10_000), 0)


class ExamApiBase(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine(
            "sqlite:///:memory:",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        Base.metadata.create_all(bind=self.engine)
        self.SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=self.engine)

        def override_get_db():
            db = self.SessionLocal()
            try:
                yield db
            finally:
                db.close()

        app.dependency_overrides[get_db] = override_get_db
        self.client = TestClient(app)
        self.patches = [
            patch("main.ensure_year_code_loaded", return_value=None),
            patch("main._current_teaching_week", return_value=6),
            patch("main.get_semester_weeks", return_value=14),
        ]
        for p in self.patches:
            p.start()

        now = datetime.now(timezone.utc)
        db = self.SessionLocal()
        try:
            db.add_all(
                [
                    User(id="teacher-1", name="Grigoreta Cojocar", role="teacher", group="", optionals=[]),
                    User(id="teacher-2", name="Ion Popescu", role="teacher", group="", optionals=[]),
                    User(id="student-1", name="Alice Doe", role="student", group="933/1", optionals=[]),
                    User(id="student-2", name="Bob Roe", role="student", group="933/2", optionals=[]),
                    User(id="student-3", name="Carol Vale", role="student", group="934/1", optionals=[]),
                    _session("s-db", SUBJECT, "Grigoreta Cojocar", now),
                    _session("s-web", RETAKE_SUBJECT, "Grigoreta Cojocar", now),
                    _session("s-art", "Arta", "Ion Popescu", now),
                    Classroom(
                        room_code="DC508",
                        building_name="Univ Dimitrie Cantemir",
                        building_group="DC",
                        target_lat=46.7729,
                        target_lng=23.6213,
                        is_excluded=False,
                    ),
                    Classroom(
                        room_code="C310",
                        building_name="Corp C",
                        building_group="C",
                        target_lat=46.77,
                        target_lng=23.62,
                        is_excluded=False,
                    ),
                    Classroom(
                        room_code="ONLINE",
                        building_name="Online",
                        building_group="ONLINE",
                        target_lat=0.0,
                        target_lng=0.0,
                        is_excluded=True,
                    ),
                ]
            )
            db.commit()
        finally:
            db.close()

    def tearDown(self):
        for p in self.patches:
            p.stop()
        app.dependency_overrides.clear()
        self.engine.dispose()

    def _window(self, days=2):
        start = datetime.now(timezone.utc) + timedelta(days=days)
        return start, start + timedelta(hours=2)

    def _payload(self, **overrides):
        start, end = self._window()
        body = {
            "subject": SUBJECT,
            "exam_type": "Exam",
            "target_scope": "933",
            "start_time": start.isoformat(),
            "end_time": end.isoformat(),
            "primary_room": "DC508",
            "seat_splits": [
                {"label": "931-933 (A-M)", "room": "C310"},
                {"label": "933/1", "room": "DC508"},
            ],
            "seat_split_note": "Bring your student card",
        }
        body.update(overrides)
        return body

    def _create(self, headers=TEACHER, **overrides):
        return self.client.post("/api/teacher/exams", json=self._payload(**overrides), headers=headers)

    def _student_exams(self, headers):
        return self.client.get("/api/student/exams", headers=headers).json()

    def _attendance_count(self):
        db = self.SessionLocal()
        try:
            return db.query(AttendanceRecord).count()
        finally:
            db.close()

    def _user_group(self, user_id):
        db = self.SessionLocal()
        try:
            return db.get(User, user_id).group
        finally:
            db.close()


class ExamFlowTests(ExamApiBase):
    def test_a_student_sees_the_room_for_their_own_seat_and_exams_touch_no_attendance(self):
        before = self._attendance_count()
        created = self._create()
        self.assertEqual(created.status_code, 201)
        body = created.json()
        self.assertEqual(body["building_name"], "Univ Dimitrie Cantemir")
        self.assertEqual(body["primary_room"], "DC508")

        alice = self._student_exams(ALICE)
        self.assertEqual(len(alice["exams"]), 1)
        self.assertEqual(alice["exams"][0]["resolved_room_for_me"], "DC508")
        self.assertFalse(alice["exams"][0]["is_pinned_retake"])

        bob = self._student_exams(BOB)
        self.assertEqual(bob["exams"][0]["resolved_room_for_me"], "C310")
        self.assertGreater(bob["exams"][0]["seconds_until_start"], 0)

        self.assertEqual(self._attendance_count(), before)

    def test_a_retake_stays_hidden_until_pinned_and_the_group_never_changes(self):
        db = self.SessionLocal()
        try:
            db.add(
                ClassSession(
                    id="s-old-ie2",
                    subject=RETAKE_SUBJECT,
                    start_time=datetime.now(timezone.utc) - timedelta(days=200),
                    end_time=datetime.now(timezone.utc) - timedelta(days=200, hours=-2),
                    building_name="Univ Dimitrie Cantemir",
                    target_lat=46.7729,
                    target_lng=23.6213,
                    radius_meters=100.0,
                    required_group="MIS2",
                    is_optional=False,
                    room="DC508",
                    teacher_name="Grigoreta Cojocar",
                    frequency="",
                    class_type="Curs",
                )
            )
            db.commit()
        finally:
            db.close()

        created = self._create(
            subject=RETAKE_SUBJECT,
            exam_type="Retake",
            target_scope="MIS2",
            seat_splits=[],
        )
        self.assertEqual(created.status_code, 201)
        self.assertEqual(self._student_exams(CAROL)["exams"], [])

        pinned = self.client.post(
            "/api/student/retakes/pin",
            json={"subject": RETAKE_SUBJECT},
            headers=CAROL,
        )
        self.assertEqual(pinned.status_code, 200)
        self.assertEqual(pinned.json()["pinned_retake_subjects"], [RETAKE_SUBJECT])
        visible = self._student_exams(CAROL)
        self.assertEqual([item["subject"] for item in visible["exams"]], [RETAKE_SUBJECT])
        self.assertTrue(visible["exams"][0]["is_pinned_retake"])
        self.assertEqual(self._user_group("student-3"), "934/1")

        unpinned = self.client.delete(f"/api/student/retakes/pin/{quote(RETAKE_SUBJECT)}", headers=CAROL)
        self.assertEqual(unpinned.json()["pinned_retake_subjects"], [])
        self.assertEqual(self._student_exams(CAROL)["exams"], [])

    def test_pinning_an_unknown_subject_is_rejected(self):
        response = self.client.post("/api/student/retakes/pin", json={"subject": "Alchimie"}, headers=CAROL)
        self.assertEqual(response.status_code, 404)

    def test_the_teacher_lists_own_and_taught_exams_and_others_see_none(self):
        exam_id = self._create().json()["id"]
        teacher_list = self.client.get("/api/teacher/exams", headers=TEACHER).json()
        self.assertEqual([item["id"] for item in teacher_list], [exam_id])
        self.assertEqual(self.client.get("/api/teacher/exams", headers=OTHER_TEACHER).json(), [])

    def test_the_teacher_can_edit_and_delete_their_exam_but_nobody_else_can(self):
        exam_id = self._create().json()["id"]
        renamed = self.client.put(
            f"/api/teacher/exams/{exam_id}",
            json=self._payload(exam_type="Colocviu", seat_split_note="Room changed"),
            headers=TEACHER,
        )
        self.assertEqual(renamed.status_code, 200)
        self.assertEqual(renamed.json()["exam_type"], "Colocviu")
        self.assertEqual(renamed.json()["seat_split_note"], "Room changed")

        self.assertEqual(
            self.client.put(f"/api/teacher/exams/{exam_id}", json=self._payload(), headers=OTHER_TEACHER).status_code,
            403,
        )
        self.assertEqual(self.client.delete(f"/api/teacher/exams/{exam_id}", headers=OTHER_TEACHER).status_code, 403)
        self.assertEqual(self.client.delete(f"/api/teacher/exams/{exam_id}", headers=TEACHER).status_code, 200)
        self.assertEqual(self._student_exams(ALICE)["exams"], [])


class ExamValidationTests(ExamApiBase):
    def test_a_window_that_does_not_end_after_it_starts_is_rejected(self):
        start, _ = self._window()
        response = self._create(end_time=start.isoformat())
        self.assertEqual(response.status_code, 422)

    def test_unknown_and_excluded_rooms_are_rejected(self):
        self.assertEqual(self._create(primary_room="NOPE1").status_code, 422)
        self.assertEqual(self._create(primary_room="ONLINE").status_code, 422)
        bad_split = self._create(seat_splits=[{"label": "933", "room": "NOPE2"}])
        self.assertEqual(bad_split.status_code, 422)

    def test_a_scope_must_be_a_known_shape(self):
        self.assertEqual(self._create(target_scope="bad scope!").status_code, 422)

    def test_a_teacher_cannot_publish_for_a_subject_they_do_not_teach(self):
        self.assertEqual(self._create(headers=OTHER_TEACHER).status_code, 403)

    def test_the_subject_list_covers_the_timetable_and_exams(self):
        subjects = self.client.get("/api/exams/subjects", headers=ALICE).json()
        self.assertIn(SUBJECT, subjects)
        self.assertIn(RETAKE_SUBJECT, subjects)
        self.assertEqual(subjects, sorted(subjects))


if __name__ == "__main__":
    unittest.main()
