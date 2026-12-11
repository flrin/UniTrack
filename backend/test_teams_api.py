import unittest
from datetime import datetime, timezone
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from database import Base, get_db
from main import app
from models import ClassSession, User
from auth_support import bearer_value

SUBJECT = "Interactiunea om-calculator"
DAY_QUERY = {"date": "2026-11-10", "days": 1}


def _session(session_id, class_type, required_group, teacher_name, hour_utc):
    return ClassSession(
        id=session_id,
        subject=SUBJECT,
        start_time=datetime(2026, 11, 10, hour_utc, 0, tzinfo=timezone.utc),
        end_time=datetime(2026, 11, 10, hour_utc + 2, 0, tzinfo=timezone.utc),
        building_name="Univ Cantemir",
        target_lat=46.7729,
        target_lng=23.6213,
        radius_meters=100.0,
        required_group=required_group,
        is_optional=False,
        room="DC508",
        teacher_name=teacher_name,
        frequency="",
        class_type=class_type,
    )


class TestTeamsApi(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine(
            "sqlite:///:memory:",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        self.SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=self.engine)
        Base.metadata.create_all(bind=self.engine)

        def override_get_db():
            db = self.SessionLocal()
            try:
                yield db
            finally:
                db.close()

        app.dependency_overrides[get_db] = override_get_db
        self.client = TestClient(app)

        # Schedule lookups call the scraper for missing year codes; no-op it here.
        self.year_patch = patch("main.ensure_year_code_loaded", return_value=None)
        self.year_patch.start()

        db = self.SessionLocal()
        try:
            db.add_all(
                [
                    User(id="teacher-1", name="Grigoreta Cojocar", role="teacher", group="", optionals=[]),
                    User(id="teacher-other", name="Ion Popescu", role="teacher", group="", optionals=[]),
                    User(id="student-1", name="Alice Doe", role="student", group="933/1", optionals=[]),
                    User(id="student-2", name="Bob Smith", role="student", group="933/2", optionals=[]),
                    # Lecture for the whole base group, taught by teacher-1.
                    _session("curs-933", "Curs", "933", "Grigoreta Cojocar", 8),
                    # Labs per subgroup. Lab 933/1 is taught by teacher-1, lab 933/2 by teacher-other.
                    _session("lab-933-1", "Laborator", "933/1", "Grigoreta Cojocar", 10),
                    _session("lab-933-2", "Laborator", "933/2", "Ion Popescu", 12),
                    # Seminar for subgroup 933/1 (student-1's schedule), taught by teacher-1.
                    _session("sem-933-1", "Seminar", "933/1", "Grigoreta Cojocar", 14),
                ]
            )
            db.commit()
        finally:
            db.close()

    def tearDown(self):
        self.year_patch.stop()
        app.dependency_overrides.clear()
        self.engine.dispose()

    def _put(self, token, **payload):
        return self.client.put(
            "/api/teacher/teams",
            json={"subject": SUBJECT, **payload},
            headers={"Authorization": bearer_value(token)},
        )

    def _schedule(self, student_id):
        response = self.client.get(
            "/api/student/schedule",
            params=DAY_QUERY,
            headers={"Authorization": bearer_value(student_id)},
        )
        self.assertEqual(response.status_code, 200, response.text)
        return {item["class_id"]: item for item in response.json()}

    def test_course_wide_code_appears_on_lecture_lab_and_seminar(self):
        response = self._put("teacher-1", team_code="x7k9p2q", note="Use @stud.ubbcluj.ro account")
        self.assertEqual(response.status_code, 200, response.text)
        self.assertIsNone(response.json()["class_type"])
        self.assertIsNone(response.json()["required_group"])

        schedule = self._schedule("student-1")
        for class_id in ("curs-933", "lab-933-1", "sem-933-1"):
            self.assertEqual(schedule[class_id]["teams"]["team_code"], "x7k9p2q", class_id)
            self.assertEqual(schedule[class_id]["teams"]["note"], "Use @stud.ubbcluj.ro account")

    def test_specificity_order_group_then_class_type_then_course(self):
        self._put("teacher-1", team_code="course-code")
        self._put("teacher-1", class_type="Laborator", team_code="labs-default")
        self._put("teacher-1", required_group="933/1", team_code="group-933-1")

        student_1 = self._schedule("student-1")
        self.assertEqual(student_1["lab-933-1"]["teams"]["team_code"], "group-933-1")
        self.assertEqual(student_1["curs-933"]["teams"]["team_code"], "course-code")
        # A group override applies to every class type of that group, seminars included.
        self.assertEqual(student_1["sem-933-1"]["teams"]["team_code"], "group-933-1")

        # The lab of subgroup 933/2 inherits the class-type default for labs, not the 933/1 override.
        self._put("teacher-other", class_type="Laborator", team_code="ion-lab")
        student_2 = self._schedule("student-2")
        self.assertEqual(student_2["lab-933-2"]["teams"]["team_code"], "ion-lab")
        self.assertEqual(student_2["curs-933"]["teams"]["team_code"], "course-code")

    def test_other_teachers_channel_does_not_leak_into_sessions(self):
        # Only teacher-1 configures a lab channel. Ion's lab for 933/2 must stay empty,
        # because teacher identity is checked before specificity.
        self._put("teacher-1", class_type="Laborator", team_code="grigoreta-lab")
        self.assertEqual(self._schedule("student-1")["lab-933-1"]["teams"]["team_code"], "grigoreta-lab")
        self.assertIsNone(self._schedule("student-2")["lab-933-2"]["teams"])

    def test_teacher_classes_carry_resolved_teams(self):
        self._put("teacher-1", team_code="x7k9p2q")
        response = self.client.get(
            "/api/teacher/classes",
            params=DAY_QUERY,
            headers={"Authorization": bearer_value("teacher-1")},
        )
        self.assertEqual(response.status_code, 200, response.text)
        items = {item["class_id"]: item for item in response.json()}
        self.assertEqual(items["lab-933-1"]["teams"]["team_code"], "x7k9p2q")
        self.assertIsNone(items.get("lab-933-2", {}).get("teams"))

    def test_student_teams_endpoint_lists_resolved_channels_once(self):
        self._put("teacher-1", team_code="x7k9p2q")
        response = self.client.get("/api/student/teams", headers={"Authorization": bearer_value("student-1")})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(len(response.json()), 1)
        self.assertEqual(response.json()[0]["team_code"], "x7k9p2q")

    def test_upsert_updates_existing_row_instead_of_duplicating(self):
        first = self._put("teacher-1", team_code="old-code").json()
        second = self._put("teacher-1", team_code="new-code").json()
        self.assertEqual(first["id"], second["id"])
        listing = self.client.get("/api/teacher/teams", headers={"Authorization": bearer_value("teacher-1")}).json()
        self.assertEqual(len(listing), 1)
        self.assertEqual(listing[0]["team_code"], "new-code")

    def test_unassigned_teacher_gets_403_for_subject(self):
        db = self.SessionLocal()
        try:
            db.add(User(id="teacher-nobody", name="Maria Ionescu", role="teacher", group="", optionals=[]))
            db.commit()
        finally:
            db.close()
        response = self._put("teacher-nobody", team_code="x")
        self.assertEqual(response.status_code, 403)

    def test_student_cannot_write_teams(self):
        response = self._put("student-1", team_code="x7k9p2q")
        self.assertEqual(response.status_code, 403)

    def test_empty_code_and_url_is_422(self):
        response = self._put("teacher-1", team_code="   ", channel_url="")
        self.assertEqual(response.status_code, 422)

    def test_non_http_channel_url_is_422(self):
        response = self._put("teacher-1", channel_url="ftp://teams.example/channel")
        self.assertEqual(response.status_code, 422)

    def test_unknown_class_type_is_422(self):
        response = self._put("teacher-1", class_type="Seminarr", team_code="x7k9p2q")
        self.assertEqual(response.status_code, 422)

    def test_delete_removes_channel_and_only_owner_can_delete(self):
        channel_id = self._put("teacher-1", team_code="x7k9p2q").json()["id"]

        forbidden = self.client.delete(
            f"/api/teacher/teams/{channel_id}", headers={"Authorization": bearer_value("teacher-other")}
        )
        self.assertEqual(forbidden.status_code, 403)

        deleted = self.client.delete(
            f"/api/teacher/teams/{channel_id}", headers={"Authorization": bearer_value("teacher-1")}
        )
        self.assertEqual(deleted.status_code, 200)
        self.assertEqual(deleted.json(), {"message": "Teams channel removed"})
        self.assertIsNone(self._schedule("student-1")["lab-933-1"]["teams"])


if __name__ == "__main__":
    unittest.main()
