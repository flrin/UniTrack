import os
import unittest
import uuid
from datetime import datetime, timedelta, timezone
from unittest.mock import patch
from urllib.parse import quote

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from database import Base, get_db
from electives import average_rating, badge_for_method, common_exam_formats, min_attendance, recommend_percent
from main import app
from models import AttendanceRecord, ClassSession, User
from auth_support import bearer_value

TEACHER = {"Authorization": bearer_value("teacher-1")}  # teaches the Programare web sessions
OTHER_TEACHER = {"Authorization": bearer_value("teacher-2")}  # teaches Arta only
ALICE = {"Authorization": bearer_value("student-1")}  # lists Programare web, attends it
BOB = {"Authorization": bearer_value("student-2")}  # lists Programare web, never attends
CAROL = {"Authorization": bearer_value("student-3")}  # lists Programare web, only visiting makeup records

WEB = "Programare web"
ART = "Arta"
WEB_SESSIONS = ("opt-web-1", "opt-web-2", "opt-web-3")
ART_SESSION = "opt-art-1"

REVIEW = {
    "subject": WEB,
    "workload_rating": 4,
    "project_heaviness": 3,
    "quality_rating": 5,
    "exam_format": "Project",
    "would_recommend": True,
    "comment": "Fun, but the project takes a month.",
}


def _optional_session(session_id, subject, teacher_name, now):
    return ClassSession(
        id=session_id,
        subject=subject,
        start_time=now - timedelta(days=3),
        end_time=now - timedelta(days=3) + timedelta(hours=2),
        building_name="Univ Dimitrie Cantemir",
        target_lat=46.7729,
        target_lng=23.6213,
        radius_meters=100.0,
        required_group="optional",
        is_optional=True,
        room="DC508",
        teacher_name=teacher_name,
        frequency="",
        class_type="Curs",
    )


class ElectiveRulesTests(unittest.TestCase):
    def test_minimum_attendance_comes_from_the_environment(self):
        with patch.dict(os.environ, {"ELECTIVE_REVIEW_MIN_ATTENDANCE": ""}):
            self.assertEqual(min_attendance(), 7)
        with patch.dict(os.environ, {"ELECTIVE_REVIEW_MIN_ATTENDANCE": "5"}):
            self.assertEqual(min_attendance(), 5)
        with patch.dict(os.environ, {"ELECTIVE_REVIEW_MIN_ATTENDANCE": "0"}):
            self.assertEqual(min_attendance(), 1)
        with patch.dict(os.environ, {"ELECTIVE_REVIEW_MIN_ATTENDANCE": "many"}):
            self.assertEqual(min_attendance(), 7)

    def test_each_verification_path_has_its_badge(self):
        self.assertEqual(badge_for_method("attendance"), "Attendance-Verified")
        self.assertEqual(badge_for_method("teacher"), "Teacher-Verified")

    def test_aggregates_round_and_handle_empty_input(self):
        self.assertIsNone(average_rating([]))
        self.assertEqual(average_rating([4, 3, 5]), 4.0)
        self.assertEqual(average_rating([1, 2]), 1.5)
        self.assertIsNone(recommend_percent([]))
        self.assertEqual(recommend_percent([True, False, True]), 66.7)

    def test_exam_formats_rank_by_count_then_name(self):
        formats = ["Oral", "Project", "Project", "Written", "Oral", "Mixed"]
        self.assertEqual(common_exam_formats(formats, limit=2), ["Oral", "Project"])
        self.assertEqual(common_exam_formats([]), [])


class ElectiveApiBase(unittest.TestCase):
    def setUp(self):
        # The fixtures have three classes per course, so pin the threshold to three (the default is seven).
        env = patch.dict(os.environ, {"ELECTIVE_REVIEW_MIN_ATTENDANCE": "3"})
        env.start()
        self.addCleanup(env.stop)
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
                    User(id="student-1", name="Alice Doe", role="student", group="933/1", optionals=[WEB]),
                    User(id="student-2", name="Bob Roe", role="student", group="933/2", optionals=[WEB]),
                    User(id="student-3", name="Carol Vale", role="student", group="934/1", optionals=[WEB]),
                    _optional_session(WEB_SESSIONS[0], WEB, "Grigoreta Cojocar", now),
                    _optional_session(WEB_SESSIONS[1], WEB, "Grigoreta Cojocar", now),
                    _optional_session(WEB_SESSIONS[2], WEB, "Grigoreta Cojocar", now),
                    _optional_session(ART_SESSION, ART, "Ion Popescu", now),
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

    def _attend(self, user_id, session_id, *, status="Present", makeup=False):
        now = datetime.now(timezone.utc)
        db = self.SessionLocal()
        try:
            db.add(
                AttendanceRecord(
                    id=str(uuid.uuid4()),
                    user_id=user_id,
                    class_session_id=session_id,
                    status=status,
                    check_in_time=now,
                    last_seen_at=now,
                    override=False,
                    is_makeup_visit=makeup,
                )
            )
            db.commit()
        finally:
            db.close()

    def _attend_regular(self, user_id, count):
        for session_id in WEB_SESSIONS[:count]:
            self._attend(user_id, session_id)

    def _submit(self, headers, **overrides):
        return self.client.post("/api/student/electives/reviews", json={**REVIEW, **overrides}, headers=headers)

    def _eligibility(self, headers):
        return self.client.get("/api/student/electives/eligible", headers=headers)


class ElectiveFlowTests(ElectiveApiBase):
    def test_an_unverified_student_cannot_review_until_the_threshold(self):
        self._attend_regular("student-1", 2)
        self.assertEqual(self._submit(ALICE).status_code, 403)
        item = self._eligibility(ALICE).json()[0]
        self.assertEqual((item["eligible"], item["present_count"], item["required_count"]), (False, 2, 3))
        self.assertIsNone(item["badge"])

    def test_reaching_the_threshold_unlocks_an_attendance_verified_review(self):
        self._attend_regular("student-1", 3)
        response = self._submit(ALICE)
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["verification_badge"], "Attendance-Verified")
        self.assertEqual(body["subject"], WEB)
        item = self._eligibility(ALICE).json()[0]
        self.assertTrue(item["eligible"])
        self.assertEqual(item["badge"], "Attendance-Verified")
        self.assertEqual(item["my_review"]["id"], body["id"])

    def test_visiting_makeup_records_never_count_toward_the_threshold(self):
        for session_id in WEB_SESSIONS:
            self._attend("student-3", session_id, makeup=True)
        self.assertEqual(self._submit(CAROL).status_code, 403)
        self.assertEqual(self._eligibility(CAROL).json()[0]["present_count"], 0)

    def test_a_teacher_verification_unlocks_a_teacher_verified_review(self):
        verify = self.client.post(
            "/api/teacher/electives/verify",
            json={"student_id": "student-2", "subject": WEB, "academic_year_label": "2026-2027"},
            headers=TEACHER,
        )
        self.assertEqual(verify.status_code, 200)
        self.assertEqual(verify.json()["badge"], "Teacher-Verified")
        response = self._submit(BOB)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["verification_badge"], "Teacher-Verified")

    def test_only_teachers_of_the_course_can_verify_and_only_optional_courses(self):
        denied = self.client.post(
            "/api/teacher/electives/verify",
            json={"student_id": "student-2", "subject": WEB},
            headers=OTHER_TEACHER,
        )
        self.assertEqual(denied.status_code, 403)
        not_optional = self.client.post(
            "/api/teacher/electives/verify",
            json={"student_id": "student-2", "subject": "Baze de date"},
            headers=TEACHER,
        )
        self.assertEqual(not_optional.status_code, 404)
        unknown_student = self.client.post(
            "/api/teacher/electives/verify",
            json={"student_id": "nobody", "subject": WEB},
            headers=TEACHER,
        )
        self.assertEqual(unknown_student.status_code, 404)

    def test_a_review_of_a_course_that_is_not_optional_is_rejected(self):
        self._attend_regular("student-1", 3)
        self.assertEqual(self._submit(ALICE, subject="Baze de date").status_code, 404)

    def test_editing_updates_the_same_review_and_keeps_the_count(self):
        self._attend_regular("student-1", 3)
        first = self._submit(ALICE).json()
        edited = self._submit(ALICE, workload_rating=2, comment="   ").json()
        self.assertEqual(edited["id"], first["id"])
        self.assertEqual(edited["workload_rating"], 2)
        self.assertIsNone(edited["comment"])

        insights = self.client.get("/api/electives/reviews", params={"subject": WEB}).json()
        self.assertEqual(insights[0]["review_count"], 1)

    def test_invalid_ratings_and_formats_are_rejected(self):
        self._attend_regular("student-1", 3)
        self.assertEqual(self._submit(ALICE, workload_rating=6).status_code, 422)
        self.assertEqual(self._submit(ALICE, quality_rating=0).status_code, 422)
        self.assertEqual(self._submit(ALICE, exam_format="Telepathy").status_code, 422)
        self.assertEqual(self._submit(ALICE, comment="x" * 801).status_code, 422)


class ElectivePublicTests(ElectiveApiBase):
    def test_public_insights_are_anonymous_and_aggregated(self):
        self._attend_regular("student-1", 3)
        self._attend_regular("student-2", 0)
        self.client.post(
            "/api/teacher/electives/verify",
            json={"student_id": "student-2", "subject": WEB},
            headers=TEACHER,
        )
        self._submit(ALICE, workload_rating=4, would_recommend=True, exam_format="Project")
        self._submit(BOB, workload_rating=2, would_recommend=False, exam_format="Project", comment=None)

        response = self.client.get(f"/api/electives/reviews?subject={quote(WEB)}")
        self.assertEqual(response.status_code, 200)
        insight = response.json()[0]
        self.assertEqual(insight["subject"], WEB)
        self.assertEqual(insight["review_count"], 2)
        self.assertEqual(insight["avg_workload"], 3.0)
        self.assertEqual(insight["recommend_percent"], 50.0)
        self.assertEqual(insight["common_exam_formats"], ["Project"])
        self.assertEqual(len(insight["reviews"]), 2)

        text = response.text
        for leaked in ("user_id", "student-1", "student-2", "Alice", "Bob", "name", "student_name"):
            self.assertNotIn(leaked, text)

    def test_public_list_covers_every_optional_course_without_login(self):
        response = self.client.get("/api/electives/reviews")
        self.assertEqual(response.status_code, 200)
        subjects = [item["subject"] for item in response.json()]
        self.assertEqual(subjects, [ART, WEB])
        art = next(item for item in response.json() if item["subject"] == ART)
        self.assertEqual(art["review_count"], 0)
        self.assertIsNone(art["avg_workload"])

    def test_only_students_can_review_and_only_the_student_sees_their_own_review(self):
        self.assertEqual(
            self.client.post("/api/student/electives/reviews", json=REVIEW, headers=TEACHER).status_code,
            403,
        )
        self.assertEqual(self.client.get("/api/student/electives/eligible", headers=TEACHER).status_code, 403)


if __name__ == "__main__":
    unittest.main()
