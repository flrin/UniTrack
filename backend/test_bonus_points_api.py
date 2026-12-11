import unittest
from datetime import datetime
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from bonus_points import normalize_class_type, rollup_by_subject, round_points, unique_subjects
from database import Base, get_db
from main import app
from models import BonusPointEntry, ClassSession, User
from auth_support import bearer_value

TEACHER = {"Authorization": bearer_value("teacher-1")}
OTHER_TEACHER = {"Authorization": bearer_value("teacher-2")}
STUDENT = {"Authorization": bearer_value("student-1")}
OTHER_STUDENT = {"Authorization": bearer_value("student-2")}

# Semester weeks for "Baze de date": Curs in week 1, Seminar in week 3, Laborator in week 5.
CURS_ID = "s-curs"
SEMINAR_ID = "s-seminar"
LAB_ID = "s-lab"
ALGO_ID = "s-algo"  # taught by teacher-2 to group 934/1, so student-1 never sees it


def _engine():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    return engine


def _session_row(session_id, subject, start, required_group, room, teacher_name, class_type):
    return ClassSession(
        id=session_id,
        subject=subject,
        start_time=datetime.fromisoformat(start.replace("Z", "+00:00")),
        end_time=datetime.fromisoformat(start.replace("08:00", "10:00").replace("Z", "+00:00")),
        building_name="Univ Dimitrie Cantemir",
        target_lat=46.7729,
        target_lng=23.6213,
        radius_meters=100.0,
        required_group=required_group,
        is_optional=False,
        room=room,
        teacher_name=teacher_name,
        frequency="",
        class_type=class_type,
    )


class BonusPointApiBase(unittest.TestCase):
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

        db = self.SessionLocal()
        try:
            db.add_all(
                [
                    User(id="teacher-1", name="Grigoreta Cojocar", role="teacher", group="", optionals=[]),
                    User(id="teacher-2", name="Ion Popescu", role="teacher", group="", optionals=[]),
                    User(id="student-1", name="Alice Doe", role="student", group="933/1", optionals=[]),
                    User(id="student-2", name="Bob Roe", role="student", group="933/2", optionals=[]),
                    _session_row(CURS_ID, "Baze de date", "2026-10-05T08:00:00Z", "933/1",
                                 "DC508", "Grigoreta Cojocar", "Curs"),
                    _session_row(SEMINAR_ID, "Baze de date", "2026-10-19T08:00:00Z", "933/1",
                                 "DC508", "Grigoreta Cojocar", "Seminar"),
                    _session_row(LAB_ID, "Baze de date", "2026-11-02T08:00:00Z", "933/1",
                                 "DC508", "Grigoreta Cojocar", "Laborator"),
                    _session_row(ALGO_ID, "Algoritmi", "2026-11-03T08:00:00Z", "934/1",
                                 "D101", "Ion Popescu", "Laborator"),
                ]
            )
            db.commit()
        finally:
            db.close()

    def tearDown(self):
        self.year_patch.stop()
        app.dependency_overrides.clear()

    def award(self, class_id, points, reason=None, student_id="student-1", headers=TEACHER):
        body = {"class_id": class_id, "student_id": student_id, "points": points}
        if reason is not None:
            body["reason"] = reason
        return self.client.post("/api/teacher/bonus-points", json=body, headers=headers)

    def activity(self, headers=STUDENT):
        response = self.client.get("/api/student/activity-scores", headers=headers)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def subject_row(self, subject="Baze de date"):
        return next(item for item in self.activity() if item["subject"] == subject)

    def roster_row(self, class_id, student_id="student-1"):
        response = self.client.get(f"/api/teacher/roster/{class_id}", headers=TEACHER)
        self.assertEqual(response.status_code, 200, response.text)
        return next(item for item in response.json() if item["student_id"] == student_id)


class TestAwardValidation(BonusPointApiBase):
    def test_negative_points_without_reason_are_rejected(self):
        response = self.award(LAB_ID, -0.25)
        self.assertEqual(response.status_code, 422, response.text)

    def test_negative_points_with_blank_reason_are_rejected(self):
        response = self.award(LAB_ID, -0.25, reason="   ")
        self.assertEqual(response.status_code, 422, response.text)

    def test_negative_points_with_reason_are_accepted(self):
        response = self.award(LAB_ID, -0.25, reason="Phone on the desk")
        self.assertEqual(response.status_code, 201, response.text)
        body = response.json()
        self.assertEqual(body["entry"]["points"], -0.25)
        self.assertEqual(body["entry"]["reason"], "Phone on the desk")
        self.assertEqual(body["session_bonus_points"], -0.25)

    def test_zero_points_are_rejected(self):
        response = self.award(LAB_ID, 0)
        self.assertEqual(response.status_code, 422, response.text)

    def test_points_outside_the_range_are_rejected(self):
        self.assertEqual(self.award(LAB_ID, 100.5).status_code, 422)
        self.assertEqual(self.award(LAB_ID, -100.5, reason="x").status_code, 422)

    def test_student_cannot_award_points(self):
        response = self.award(LAB_ID, 0.5, headers=STUDENT)
        self.assertEqual(response.status_code, 403, response.text)

    def test_teacher_not_assigned_to_the_class_cannot_award(self):
        response = self.award(LAB_ID, 0.5, headers=OTHER_TEACHER)
        self.assertEqual(response.status_code, 403, response.text)

    def test_student_outside_the_class_cannot_receive_points(self):
        response = self.award(LAB_ID, 0.5, student_id="student-2")
        self.assertEqual(response.status_code, 403, response.text)

    def test_unknown_student_is_not_found(self):
        response = self.award(LAB_ID, 0.5, student_id="nobody")
        self.assertEqual(response.status_code, 404, response.text)


class TestSemesterRollup(BonusPointApiBase):
    def test_enrolled_subject_without_points_is_listed_with_zeros(self):
        row = self.subject_row()
        self.assertEqual(row["bonus_total"], 0.0)
        self.assertEqual(row["breakdown_by_type"], {})
        self.assertEqual(row["entries"], [])
        self.assertEqual(row["continuous_total"], 0.0)

    def test_multi_week_rollup_matches_total_and_breakdown(self):
        self.assertEqual(self.award(CURS_ID, 0.25).status_code, 201)
        self.assertEqual(self.award(SEMINAR_ID, 0.5).status_code, 201)
        self.assertEqual(self.award(LAB_ID, 1.0).status_code, 201)
        self.assertEqual(self.award(LAB_ID, -0.25, reason="Left the lab early").status_code, 201)

        row = self.subject_row()
        self.assertEqual(row["bonus_total"], 1.5)
        self.assertEqual(row["continuous_total"], 1.5)
        self.assertEqual(row["breakdown_by_type"], {"Curs": 0.25, "Seminar": 0.5, "Laborator": 0.75})
        self.assertEqual(len(row["entries"]), 4)

    def test_float_sums_do_not_drift(self):
        self.assertEqual(self.award(CURS_ID, 0.25).status_code, 201)
        self.assertEqual(self.award(CURS_ID, 0.5).status_code, 201)
        self.assertEqual(self.subject_row()["bonus_total"], 0.75)

    def test_voided_entry_leaves_totals_but_stays_in_the_audit_ledger(self):
        awarded = self.award(LAB_ID, 1.0)
        entry_id = awarded.json()["entry"]["id"]
        self.assertEqual(self.subject_row()["bonus_total"], 1.0)

        voided = self.client.post(f"/api/teacher/bonus-points/{entry_id}/void", headers=TEACHER)
        self.assertEqual(voided.status_code, 200, voided.text)
        self.assertEqual(voided.json()["entry"]["is_voided"], True)
        self.assertEqual(voided.json()["session_bonus_points"], 0.0)

        row = self.subject_row()
        self.assertEqual(row["bonus_total"], 0.0)
        self.assertEqual(row["entries"], [])

        ledger = self.client.get("/api/teacher/bonus-points", headers=TEACHER).json()
        self.assertEqual([(item["id"], item["is_voided"]) for item in ledger], [(entry_id, True)])

    def test_voiding_twice_is_harmless(self):
        entry_id = self.award(LAB_ID, 1.0).json()["entry"]["id"]
        self.client.post(f"/api/teacher/bonus-points/{entry_id}/void", headers=TEACHER)
        again = self.client.post(f"/api/teacher/bonus-points/{entry_id}/void", headers=TEACHER)
        self.assertEqual(again.status_code, 200, again.text)
        self.assertEqual(self.subject_row()["bonus_total"], 0.0)

    def test_other_teacher_cannot_void_the_entry(self):
        entry_id = self.award(LAB_ID, 1.0).json()["entry"]["id"]
        response = self.client.post(f"/api/teacher/bonus-points/{entry_id}/void", headers=OTHER_TEACHER)
        self.assertEqual(response.status_code, 403, response.text)
        self.assertEqual(self.subject_row()["bonus_total"], 1.0)

    def test_student_cannot_void_entries(self):
        entry_id = self.award(LAB_ID, 1.0).json()["entry"]["id"]
        response = self.client.post(f"/api/teacher/bonus-points/{entry_id}/void", headers=STUDENT)
        self.assertEqual(response.status_code, 403, response.text)

    def test_student_activity_endpoint_requires_a_student(self):
        response = self.client.get("/api/student/activity-scores", headers=TEACHER)
        self.assertEqual(response.status_code, 403, response.text)


class TestRosterAndTeacherViews(BonusPointApiBase):
    def test_roster_reflects_session_and_subject_totals(self):
        self.award(CURS_ID, 0.25)
        self.award(LAB_ID, 0.5)

        row = self.roster_row(LAB_ID)
        self.assertEqual(row["session_bonus_points"], 0.5)
        self.assertEqual(row["subject_activity_total"], 0.75)

    def test_roster_session_total_counts_only_that_class_session(self):
        self.award(SEMINAR_ID, 1.0)
        row = self.roster_row(LAB_ID)
        self.assertEqual(row["session_bonus_points"], 0.0)
        self.assertEqual(row["subject_activity_total"], 1.0)

    def test_roster_ignores_voided_entries(self):
        entry_id = self.award(LAB_ID, 0.5).json()["entry"]["id"]
        self.client.post(f"/api/teacher/bonus-points/{entry_id}/void", headers=TEACHER)
        row = self.roster_row(LAB_ID)
        self.assertEqual(row["session_bonus_points"], 0.0)
        self.assertEqual(row["subject_activity_total"], 0.0)

    def test_ledger_filters_by_class_type(self):
        self.award(CURS_ID, 0.25)
        self.award(LAB_ID, 0.5)
        response = self.client.get(
            "/api/teacher/bonus-points", params={"class_type": "Laborator"}, headers=TEACHER
        )
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual([item["class_type"] for item in response.json()], ["Laborator"])

    def test_ledger_is_limited_to_the_teachers_own_classes(self):
        self.award(LAB_ID, 0.5)
        self.assertEqual(self.client.get("/api/teacher/bonus-points", headers=OTHER_TEACHER).json(), [])

    def test_summary_gives_per_student_subject_totals(self):
        self.award(CURS_ID, 0.25)
        self.award(LAB_ID, 0.75)
        response = self.client.get(
            "/api/teacher/bonus-points/summary", params={"subject": "Baze de date"}, headers=TEACHER
        )
        self.assertEqual(response.status_code, 200, response.text)
        rows = response.json()
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["student_id"], "student-1")
        self.assertEqual(rows[0]["total_points"], 1.0)
        self.assertEqual(rows[0]["breakdown_by_type"], {"Curs": 0.25, "Laborator": 0.75})

    def test_summary_group_filter(self):
        self.award(LAB_ID, 0.5)
        none_in_group = self.client.get(
            "/api/teacher/bonus-points/summary", params={"group": "934/1"}, headers=TEACHER
        )
        self.assertEqual(none_in_group.json(), [])

    def test_award_pushes_bonus_awarded_to_the_student(self):
        publish = MagicMock()
        with patch("main.ws_manager.publish_threadsafe", publish):
            self.assertEqual(self.award(LAB_ID, 0.5).status_code, 201)

        publish.assert_called_once()
        envelope = publish.call_args.args[0]
        self.assertEqual(envelope["type"], "bonus.awarded")
        self.assertEqual(envelope["class_id"], LAB_ID)
        self.assertEqual(publish.call_args.kwargs["user_ids"], ["student-1"])
        payload = envelope["payload"]
        self.assertEqual(payload["points"], 0.5)
        self.assertEqual(payload["class_type"], "Laborator")
        self.assertEqual(payload["session_bonus_points"], 0.5)
        self.assertEqual(payload["subject_activity_total"], 0.5)


class TestBonusPointRules(unittest.TestCase):
    def test_class_type_normalisation(self):
        self.assertEqual(normalize_class_type("Curs"), "Curs")
        self.assertEqual(normalize_class_type(" course "), "Curs")
        self.assertEqual(normalize_class_type("Lecture"), "Curs")
        self.assertEqual(normalize_class_type("Seminar"), "Seminar")
        self.assertEqual(normalize_class_type("Laborator"), "Laborator")
        self.assertEqual(normalize_class_type("Lab"), "Laborator")
        self.assertEqual(normalize_class_type(None), "Other")
        self.assertEqual(normalize_class_type("Proiect"), "Other")

    def test_round_points_removes_drift_and_negative_zero(self):
        self.assertEqual(round_points(0.1 + 0.2), 0.3)
        self.assertEqual(str(round_points(-0.0)), "0.0")

    def test_rollup_groups_subjects_case_insensitively(self):
        totals = rollup_by_subject([
            ("Baze de date", "Curs", 0.25),
            ("baze de date ", "Laborator", 0.5),
            ("Algoritmi", "Seminar", 1.0),
        ])
        self.assertEqual(totals["baze de date"].subject, "Baze de date")
        self.assertEqual(totals["baze de date"].total, 0.75)
        self.assertEqual(totals["baze de date"].breakdown, {"Curs": 0.25, "Laborator": 0.5})
        self.assertEqual(totals["algoritmi"].total, 1.0)

    def test_unique_subjects_dedupes_and_sorts(self):
        names = ["Sisteme", "baze de date", "Baze de Date", "", None, "Algoritmi"]
        self.assertEqual(unique_subjects(names), ["Algoritmi", "baze de date", "Sisteme"])


if __name__ == "__main__":
    unittest.main()
