import unittest
from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from database import Base, get_db
from main import app
from models import AttendanceRecord, ClassSession, User
from auth_support import bearer_value


class TestTeacherApi(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine(
            "sqlite:///:memory:",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        self.SessionLocal = sessionmaker(
            autocommit=False, autoflush=False, bind=self.engine
        )
        Base.metadata.create_all(bind=self.engine)

        def override_get_db():
            db = self.SessionLocal()
            try:
                yield db
            finally:
                db.close()

        app.dependency_overrides[get_db] = override_get_db
        self.client = TestClient(app)

        db = self.SessionLocal()
        try:
            db.add_all(
                [
                    User(
                        id="teacher-1",
                        name="Grigoreta Cojocar",
                        role="teacher",
                        group="",
                        optionals=[],
                    ),
                    User(
                        id="teacher-other",
                        name="Ion Popescu",
                        role="teacher",
                        group="",
                        optionals=[],
                    ),
                    User(
                        id="student-1",
                        name="Alice Doe",
                        role="student",
                        group="933/1",
                        optionals=["Cloud Computing"],
                    ),
                    User(
                        id="student-2",
                        name="Bob Smith",
                        role="student",
                        group="933/2",
                        optionals=["Machine Learning"],
                    ),
                    User(
                        id="student-3",
                        name="Charlie Brown",
                        role="student",
                        group="933/1",
                        optionals=[],
                    ),
                    ClassSession(
                        id="cls-cojocar-lab",
                        subject="Interactiunea om-calculator",
                        start_time=datetime(2026, 11, 10, 8, 0, tzinfo=timezone.utc),
                        end_time=datetime(2026, 11, 10, 10, 0, tzinfo=timezone.utc),
                        building_name="Univ Dimitrie Cantemir, etaj 5",
                        room="DC508",
                        class_type="Laborator",
                        target_lat=46.5743,
                        target_lng=23.7841,
                        radius_meters=100.0,
                        required_group="933/1",
                        is_optional=False,
                        teacher_name="Conf. COJOCAR Grigoreta",
                    ),
                    ClassSession(
                        id="cls-cojocar-course",
                        subject="Interactiunea om-calculator",
                        start_time=datetime(2026, 11, 10, 10, 0, tzinfo=timezone.utc),
                        end_time=datetime(2026, 11, 10, 12, 0, tzinfo=timezone.utc),
                        building_name="Cladirea Centrala UBB",
                        room="2/I",
                        class_type="Curs",
                        target_lat=46.7679,
                        target_lng=23.5898,
                        radius_meters=100.0,
                        required_group="933",
                        is_optional=False,
                        teacher_name="Grigoreta Cojocar",
                    ),
                    ClassSession(
                        id="cls-cojocar-elective",
                        subject="Cloud Computing",
                        start_time=datetime(2026, 11, 10, 12, 0, tzinfo=timezone.utc),
                        end_time=datetime(2026, 11, 10, 14, 0, tzinfo=timezone.utc),
                        building_name="Cladirea FSEGA",
                        room="L402",
                        class_type="Laborator",
                        target_lat=46.7732,
                        target_lng=23.6236,
                        radius_meters=100.0,
                        required_group="optional",
                        is_optional=True,
                        teacher_name="Conf. dr. Grigoreta Cojocar",
                    ),
                    ClassSession(
                        id="cls-other-teacher",
                        subject="Baze de date",
                        start_time=datetime(2026, 11, 10, 14, 0, tzinfo=timezone.utc),
                        end_time=datetime(2026, 11, 10, 16, 0, tzinfo=timezone.utc),
                        building_name="Cladirea FSEGA",
                        room="L301",
                        class_type="Laborator",
                        target_lat=46.7732,
                        target_lng=23.6236,
                        radius_meters=100.0,
                        required_group="933/1",
                        is_optional=False,
                        teacher_name="Lect. Popescu Ion",
                    ),
                    ClassSession(
                        id="cls-cojocar-next-week",
                        subject="Interactiunea om-calculator",
                        start_time=datetime(2026, 11, 17, 8, 0, tzinfo=timezone.utc),
                        end_time=datetime(2026, 11, 17, 10, 0, tzinfo=timezone.utc),
                        building_name="Univ Dimitrie Cantemir, etaj 5",
                        room="DC508",
                        class_type="Laborator",
                        target_lat=46.5743,
                        target_lng=23.7841,
                        radius_meters=100.0,
                        required_group="933/1",
                        is_optional=False,
                        teacher_name="Conf. COJOCAR Grigoreta",
                    ),
                ]
            )
            db.commit()
        finally:
            db.close()

    def tearDown(self):
        app.dependency_overrides.clear()
        Base.metadata.drop_all(bind=self.engine)
        self.engine.dispose()

    # -----------------------------------------------------------------------
    # GET /api/teacher/classes
    # -----------------------------------------------------------------------

    def test_classes_requires_auth(self):
        resp = self.client.get("/api/teacher/classes")
        self.assertEqual(resp.status_code, 401)

        resp = self.client.get(
            "/api/teacher/classes", headers={"Authorization": "Bearer   "}
        )
        self.assertEqual(resp.status_code, 401)

    def test_classes_requires_teacher_role(self):
        resp = self.client.get(
            "/api/teacher/classes", headers={"Authorization": bearer_value("student-1")}
        )
        self.assertEqual(resp.status_code, 403)

    def test_classes_returns_only_assigned_classes(self):
        resp = self.client.get(
            "/api/teacher/classes", headers={"Authorization": bearer_value("teacher-1")}
        )
        self.assertEqual(resp.status_code, 200)
        items = resp.json()
        ids = [item["class_id"] for item in items]
        self.assertIn("cls-cojocar-lab", ids)
        self.assertIn("cls-cojocar-course", ids)
        self.assertIn("cls-cojocar-elective", ids)
        self.assertIn("cls-cojocar-next-week", ids)
        self.assertNotIn("cls-other-teacher", ids)

        first = items[0]
        self.assertEqual(first["class_id"], "cls-cojocar-lab")
        self.assertEqual(first["id"], "cls-cojocar-lab")
        self.assertEqual(first["subject"], "Interactiunea om-calculator")
        self.assertEqual(first["group"], "933/1")
        self.assertEqual(first["required_group"], "933/1")
        self.assertEqual(first["building_name"], "Univ Dimitrie Cantemir, etaj 5")
        self.assertEqual(first["room"], "DC508")
        self.assertEqual(first["class_type"], "Laborator")
        self.assertEqual(first["is_optional"], False)
        self.assertEqual(first["start_time"], "2026-11-10T08:00:00Z")
        self.assertEqual(first["end_time"], "2026-11-10T10:00:00Z")

    def test_classes_date_filtering(self):
        resp = self.client.get(
            "/api/teacher/classes?date=2026-11-10&days=1",
            headers={"Authorization": bearer_value("teacher-1")},
        )
        self.assertEqual(resp.status_code, 200)
        items = resp.json()
        ids = [item["class_id"] for item in items]
        self.assertIn("cls-cojocar-lab", ids)
        self.assertIn("cls-cojocar-course", ids)
        self.assertIn("cls-cojocar-elective", ids)
        self.assertNotIn("cls-cojocar-next-week", ids)

    # -----------------------------------------------------------------------
    # GET /api/teacher/roster/{class_id}
    # -----------------------------------------------------------------------

    def test_roster_auth_and_scoping(self):
        # Missing auth
        self.assertEqual(
            self.client.get("/api/teacher/roster/cls-cojocar-lab").status_code, 401
        )
        # Student cannot view roster
        self.assertEqual(
            self.client.get(
                "/api/teacher/roster/cls-cojocar-lab",
                headers={"Authorization": bearer_value("student-1")},
            ).status_code,
            403,
        )
        # Class not found
        self.assertEqual(
            self.client.get(
                "/api/teacher/roster/non-existent-cls",
                headers={"Authorization": bearer_value("teacher-1")},
            ).status_code,
            404,
        )
        # Teacher not assigned to class
        self.assertEqual(
            self.client.get(
                "/api/teacher/roster/cls-other-teacher",
                headers={"Authorization": bearer_value("teacher-1")},
            ).status_code,
            403,
        )

    def test_roster_student_matching_subgroup(self):
        resp = self.client.get(
            "/api/teacher/roster/cls-cojocar-lab",
            headers={"Authorization": bearer_value("teacher-1")},
        )
        self.assertEqual(resp.status_code, 200)
        roster = resp.json()
        student_ids = [s["id"] for s in roster]
        # Only students in group 933/1 match cls-cojocar-lab
        self.assertIn("student-1", student_ids)
        self.assertIn("student-3", student_ids)
        self.assertNotIn("student-2", student_ids)

    def test_roster_student_matching_base_group(self):
        resp = self.client.get(
            "/api/teacher/roster/cls-cojocar-course",
            headers={"Authorization": bearer_value("teacher-1")},
        )
        self.assertEqual(resp.status_code, 200)
        roster = resp.json()
        student_ids = [s["id"] for s in roster]
        # All students in group 933 (both 933/1 and 933/2) match
        self.assertIn("student-1", student_ids)
        self.assertIn("student-2", student_ids)
        self.assertIn("student-3", student_ids)

    def test_roster_student_matching_elective(self):
        resp = self.client.get(
            "/api/teacher/roster/cls-cojocar-elective",
            headers={"Authorization": bearer_value("teacher-1")},
        )
        self.assertEqual(resp.status_code, 200)
        roster = resp.json()
        student_ids = [s["id"] for s in roster]
        # Only student-1 selected "Cloud Computing"
        self.assertIn("student-1", student_ids)
        self.assertNotIn("student-2", student_ids)
        self.assertNotIn("student-3", student_ids)

    def test_roster_missing_attendance_is_pending(self):
        resp = self.client.get(
            "/api/teacher/roster/cls-cojocar-lab",
            headers={"Authorization": bearer_value("teacher-1")},
        )
        self.assertEqual(resp.status_code, 200)
        roster = resp.json()
        student1 = next(s for s in roster if s["id"] == "student-1")
        self.assertEqual(student1["status"], "Pending")
        self.assertEqual(student1["override"], False)
        self.assertIsNone(student1["last_seen_seconds_ago"])

    def test_roster_active_attendance_is_present(self):
        db = self.SessionLocal()
        now = datetime.now(timezone.utc)
        try:
            db.add(
                AttendanceRecord(
                    id="att-active",
                    user_id="student-1",
                    class_session_id="cls-cojocar-lab",
                    status="Present",
                    check_in_time=now - timedelta(seconds=30),
                    last_seen_at=now - timedelta(seconds=30),
                    override=False,
                )
            )
            db.commit()
        finally:
            db.close()

        resp = self.client.get(
            "/api/teacher/roster/cls-cojocar-lab",
            headers={"Authorization": bearer_value("teacher-1")},
        )
        self.assertEqual(resp.status_code, 200)
        roster = resp.json()
        student1 = next(s for s in roster if s["id"] == "student-1")
        self.assertEqual(student1["status"], "Present")
        self.assertEqual(student1["override"], False)
        self.assertIsNotNone(student1["last_seen_seconds_ago"])
        self.assertTrue(25 <= student1["last_seen_seconds_ago"] <= 35)

    def test_roster_120_second_boundary_and_stale_records(self):
        db = self.SessionLocal()
        now = datetime.now(timezone.utc)
        try:
            # student-1 is at 120s (still Present)
            db.add(
                AttendanceRecord(
                    id="att-boundary",
                    user_id="student-1",
                    class_session_id="cls-cojocar-lab",
                    status="Present",
                    check_in_time=now - timedelta(seconds=120),
                    last_seen_at=now - timedelta(seconds=120),
                    override=False,
                )
            )
            # student-3 is at 125s (older than 120s -> Left Early)
            db.add(
                AttendanceRecord(
                    id="att-stale",
                    user_id="student-3",
                    class_session_id="cls-cojocar-lab",
                    status="Present",
                    check_in_time=now - timedelta(seconds=125),
                    last_seen_at=now - timedelta(seconds=125),
                    override=False,
                )
            )
            db.commit()
        finally:
            db.close()

        resp = self.client.get(
            "/api/teacher/roster/cls-cojocar-lab",
            headers={"Authorization": bearer_value("teacher-1")},
        )
        self.assertEqual(resp.status_code, 200)
        roster = resp.json()

        s1 = next(s for s in roster if s["id"] == "student-1")
        self.assertEqual(s1["status"], "Present")

        s3 = next(s for s in roster if s["id"] == "student-3")
        self.assertEqual(s3["status"], "Left Early")

    def test_roster_overridden_status_not_reclassified_as_stale(self):
        db = self.SessionLocal()
        now = datetime.now(timezone.utc)
        try:
            db.add(
                AttendanceRecord(
                    id="att-override",
                    user_id="student-1",
                    class_session_id="cls-cojocar-lab",
                    status="Present",
                    check_in_time=now - timedelta(seconds=500),
                    last_seen_at=now - timedelta(seconds=500),
                    override=True,
                )
            )
            db.commit()
        finally:
            db.close()

        resp = self.client.get(
            "/api/teacher/roster/cls-cojocar-lab",
            headers={"Authorization": bearer_value("teacher-1")},
        )
        self.assertEqual(resp.status_code, 200)
        roster = resp.json()
        s1 = next(s for s in roster if s["id"] == "student-1")
        self.assertEqual(s1["status"], "Present")
        self.assertEqual(s1["override"], True)

    # -----------------------------------------------------------------------
    # POST /api/teacher/override
    # -----------------------------------------------------------------------

    def test_override_auth_and_validations(self):
        # 401 without auth
        self.assertEqual(
            self.client.post(
                "/api/teacher/override",
                json={"class_id": "cls-cojocar-lab", "student_id": "student-1"},
            ).status_code,
            401,
        )
        # 403 when student calls override
        self.assertEqual(
            self.client.post(
                "/api/teacher/override",
                headers={"Authorization": bearer_value("student-1")},
                json={"class_id": "cls-cojocar-lab", "student_id": "student-1"},
            ).status_code,
            403,
        )
        # 404 when class not found
        self.assertEqual(
            self.client.post(
                "/api/teacher/override",
                headers={"Authorization": bearer_value("teacher-1")},
                json={"class_id": "non-existent", "student_id": "student-1"},
            ).status_code,
            404,
        )
        # 403 when teacher not assigned
        self.assertEqual(
            self.client.post(
                "/api/teacher/override",
                headers={"Authorization": bearer_value("teacher-1")},
                json={"class_id": "cls-other-teacher", "student_id": "student-1"},
            ).status_code,
            403,
        )
        # 404 when student not found
        self.assertEqual(
            self.client.post(
                "/api/teacher/override",
                headers={"Authorization": bearer_value("teacher-1")},
                json={"class_id": "cls-cojocar-lab", "student_id": "non-existent"},
            ).status_code,
            404,
        )
        # 400 when target user is not a student
        self.assertEqual(
            self.client.post(
                "/api/teacher/override",
                headers={"Authorization": bearer_value("teacher-1")},
                json={"class_id": "cls-cojocar-lab", "student_id": "teacher-other"},
            ).status_code,
            400,
        )
        # 422 missing student_id and user_id
        self.assertEqual(
            self.client.post(
                "/api/teacher/override",
                headers={"Authorization": bearer_value("teacher-1")},
                json={"class_id": "cls-cojocar-lab"},
            ).status_code,
            422,
        )
        # 422 invalid status
        self.assertEqual(
            self.client.post(
                "/api/teacher/override",
                headers={"Authorization": bearer_value("teacher-1")},
                json={
                    "class_id": "cls-cojocar-lab",
                    "student_id": "student-1",
                    "status": "UnknownStatus",
                },
            ).status_code,
            422,
        )

    def test_override_creates_and_updates_record_and_persists_against_heartbeats(self):
        # 1. Override new record using student_id
        resp = self.client.post(
            "/api/teacher/override",
            headers={"Authorization": bearer_value("teacher-1")},
            json={"class_id": "cls-cojocar-lab", "student_id": "student-1"},
        )
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json(), {"message": "Attendance overridden"})

        # Verify DB record
        db = self.SessionLocal()
        try:
            rec = (
                db.query(AttendanceRecord)
                .filter_by(user_id="student-1", class_session_id="cls-cojocar-lab")
                .first()
            )
            self.assertIsNotNone(rec)
            self.assertEqual(rec.status, "Present")
            self.assertEqual(rec.override, True)
        finally:
            db.close()

        # 2. Student fires GPS heartbeat far away (out of radius)
        checkin_resp = self.client.post(
            "/api/student/checkin",
            headers={"Authorization": bearer_value("student-1")},
            json={
                "class_id": "cls-cojocar-lab",
                "user_lat": 0.0,
                "user_lng": 0.0,
            },
        )
        self.assertEqual(checkin_resp.status_code, 200)
        # Status MUST stay "Present" because override is true
        self.assertEqual(checkin_resp.json()["status"], "Present")

        # 3. Roster polling reflects overridden status and does not mark as stale
        roster_resp = self.client.get(
            "/api/teacher/roster/cls-cojocar-lab",
            headers={"Authorization": bearer_value("teacher-1")},
        )
        self.assertEqual(roster_resp.status_code, 200)
        s1 = next(s for s in roster_resp.json() if s["id"] == "student-1")
        self.assertEqual(s1["status"], "Present")
        self.assertEqual(s1["override"], True)

    def test_override_supports_user_id_alias(self):
        # Override using user_id instead of student_id
        resp = self.client.post(
            "/api/teacher/override",
            headers={"Authorization": bearer_value("teacher-1")},
            json={"class_id": "cls-cojocar-lab", "user_id": "student-3"},
        )
        self.assertEqual(resp.status_code, 200)

        db = self.SessionLocal()
        try:
            rec = (
                db.query(AttendanceRecord)
                .filter_by(user_id="student-3", class_session_id="cls-cojocar-lab")
                .first()
            )
            self.assertIsNotNone(rec)
            self.assertEqual(rec.status, "Present")
            self.assertEqual(rec.override, True)
        finally:
            db.close()

    def test_course_consolidation_and_year_specialization_label(self):
        # Add duplicate course session rows for groups 931 and 932 at same time as cls-cojocar-course (which is 933)
        db = self.SessionLocal()
        try:
            db.add_all(
                [
                    ClassSession(
                        id="cls-cojocar-course-931",
                        subject="Interactiunea om-calculator",
                        start_time=datetime(2026, 11, 10, 10, 0, tzinfo=timezone.utc),
                        end_time=datetime(2026, 11, 10, 12, 0, tzinfo=timezone.utc),
                        building_name="Cladirea Centrala UBB",
                        room="2/I",
                        class_type="Curs",
                        target_lat=46.7679,
                        target_lng=23.5898,
                        radius_meters=100.0,
                        required_group="931",
                        is_optional=False,
                        teacher_name="Grigoreta Cojocar",
                    ),
                    ClassSession(
                        id="cls-cojocar-course-932",
                        subject="Interactiunea om-calculator",
                        start_time=datetime(2026, 11, 10, 10, 0, tzinfo=timezone.utc),
                        end_time=datetime(2026, 11, 10, 12, 0, tzinfo=timezone.utc),
                        building_name="Cladirea Centrala UBB",
                        room="2/I",
                        class_type="Curs",
                        target_lat=46.7679,
                        target_lng=23.5898,
                        radius_meters=100.0,
                        required_group="932",
                        is_optional=False,
                        teacher_name="Grigoreta Cojocar",
                    ),
                ]
            )
            db.commit()
        finally:
            db.close()

        resp = self.client.get(
            "/api/teacher/classes?date=2026-11-10&days=1",
            headers={"Authorization": bearer_value("teacher-1")},
        )
        self.assertEqual(resp.status_code, 200)
        items = resp.json()

        # There should only be ONE course item for 10:00 - 12:00, not three
        course_items = [i for i in items if i["subject"] == "Interactiunea om-calculator" and i["class_type"] == "Curs"]
        self.assertEqual(len(course_items), 1)

        course = course_items[0]
        # Should display year/specialization IE3 rather than groups 931/932/933
        self.assertEqual(course["group"], "IE3")
        self.assertEqual(course["required_group"], "IE3")

        # Roster for this consolidated course should include all students in year IE3 (both 933/1 and 933/2)
        roster_resp = self.client.get(
            f"/api/teacher/roster/{course['class_id']}",
            headers={"Authorization": bearer_value("teacher-1")},
        )
        self.assertEqual(roster_resp.status_code, 200)
        roster = roster_resp.json()
        student_ids = [s["id"] for s in roster]
        self.assertIn("student-1", student_ids)
        self.assertIn("student-2", student_ids)
        self.assertIn("student-3", student_ids)

        # Manual override on this consolidated course
        override_resp = self.client.post(
            "/api/teacher/override",
            headers={"Authorization": bearer_value("teacher-1")},
            json={"class_id": course["class_id"], "student_id": "student-2", "status": "Present"},
        )
        self.assertEqual(override_resp.status_code, 200)

        # Roster reflects the override
        roster_resp2 = self.client.get(
            f"/api/teacher/roster/{course['class_id']}",
            headers={"Authorization": bearer_value("teacher-1")},
        )
        s2 = next(s for s in roster_resp2.json() if s["id"] == "student-2")
        self.assertEqual(s2["status"], "Present")
        self.assertEqual(s2["override"], True)


if __name__ == "__main__":
    unittest.main()
