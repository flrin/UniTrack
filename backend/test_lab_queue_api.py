import unittest
import uuid
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from fastapi import HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from database import Base, get_db
from lab_queue import (
    DEFAULT_GRADING_SECONDS,
    average_grading_seconds,
    estimate_wait_minutes,
    grading_duration_seconds,
    next_position_order,
    remaining_current_seconds,
)
from main import app, verify_student_present_in_session
from models import (
    AttendanceRecord,
    ClassSession,
    LabCheckpointGrade,
    LabMilestoneDefinition,
    LabQueueTicket,
    StoredFile,
    User,
)

from auth_support import authed_ws, bearer_value

TEACHER = {"Authorization": bearer_value("teacher-1")}  # teaches the lab s-lab (group 933/1)
OTHER_TEACHER = {"Authorization": bearer_value("teacher-2")}  # teaches only s-lab-934
ALICE = {"Authorization": bearer_value("student-1")}  # 933/1, home lab s-lab
BOB = {"Authorization": bearer_value("student-2")}  # 933/2, never checked in
CAROL = {"Authorization": bearer_value("student-3")}  # 934/1, visiting s-lab
DAN = {"Authorization": bearer_value("student-4")}  # 933/1, home lab s-lab

LAB = "s-lab"
SUBJECT = "Baze de date"
ROOM_LAT, ROOM_LNG = 46.7729, 23.6213
FAR_LAT, FAR_LNG = 46.80, 23.60  # about 3 km away


class LabQueueHelperTests(unittest.TestCase):
    def test_average_defaults_until_two_samples(self):
        self.assertEqual(average_grading_seconds([]), DEFAULT_GRADING_SECONDS)
        self.assertEqual(average_grading_seconds([600.0]), DEFAULT_GRADING_SECONDS)
        self.assertEqual(average_grading_seconds([600.0, 300.0]), 450.0)

    def test_implausible_durations_are_not_samples(self):
        start = datetime(2026, 11, 2, 9, 0, tzinfo=timezone.utc)
        self.assertIsNone(grading_duration_seconds(start, start + timedelta(seconds=10)))
        self.assertIsNone(grading_duration_seconds(start, start + timedelta(minutes=50)))
        self.assertIsNone(grading_duration_seconds(None, start))
        self.assertEqual(grading_duration_seconds(start, start + timedelta(minutes=5)), 300.0)

    def test_wait_estimate_counts_the_current_student_and_those_ahead(self):
        self.assertEqual(estimate_wait_minutes(0, 300.0, None), 0)
        self.assertEqual(estimate_wait_minutes(2, 300.0, 120.0), 12)  # ceil((120 + 2 * 300) / 60)

    def test_remaining_time_never_drops_below_a_minute(self):
        now = datetime(2026, 11, 2, 9, 30, tzinfo=timezone.utc)
        self.assertEqual(remaining_current_seconds(now - timedelta(minutes=20), now, 300.0), 60.0)

    def test_positions_only_grow(self):
        self.assertEqual(next_position_order(None), 1)
        self.assertEqual(next_position_order(4), 5)


class LabQueueApiBase(unittest.TestCase):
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
            # The teaching week is date-dependent; pin it so the late penalty is deterministic (due 2, submitted 6).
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
                    User(id="student-4", name="Dan Ion", role="student", group="933/1", optionals=[]),
                    _session(LAB, "933/1", "Grigoreta Cojocar", now),
                    _session("s-lab-934", "934/1", "Ion Popescu", now),
                    _session("s-curs", "933/1", "Grigoreta Cojocar", now, class_type="Curs"),
                    LabMilestoneDefinition(
                        id="m-lab1",
                        teacher_id="teacher-1",
                        subject=SUBJECT,
                        group_scope="933/1",
                        order_index=1,
                        title="Lab 1",
                        max_points=10.0,
                        due_week=2,
                        penalty_per_week=1.0,
                        max_penalty=None,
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

    def _attend(self, user_id, session_id, *, status="Present", seconds_ago=0, override=False, makeup=False):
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
                    last_seen_at=now - timedelta(seconds=seconds_ago),
                    override=override,
                    is_makeup_visit=makeup,
                )
            )
            db.commit()
        finally:
            db.close()

    def _join(self, headers, note="Lab 1 demo", milestone_id=None, attachment_file_id=None, class_id=LAB):
        body = {"note": note}
        if milestone_id:
            body["milestone_id"] = milestone_id
        if attachment_file_id:
            body["attachment_file_id"] = attachment_file_id
        return self.client.post(f"/api/queue/{class_id}/join", json=body, headers=headers)

    def _next(self, body=None):
        return self.client.post(f"/api/teacher/queue/{LAB}/next", json=body, headers=TEACHER)

    def _queue(self, headers=TEACHER):
        return self.client.get(f"/api/queue/{LAB}", headers=headers)


def _session(session_id, group, teacher_name, now, class_type="Laborator"):
    return ClassSession(
        id=session_id,
        subject=SUBJECT,
        start_time=now - timedelta(minutes=30),
        end_time=now + timedelta(minutes=90),
        building_name="Univ Dimitrie Cantemir",
        target_lat=ROOM_LAT,
        target_lng=ROOM_LNG,
        radius_meters=100.0,
        required_group=group,
        is_optional=False,
        room="DC508",
        teacher_name=teacher_name,
        frequency="",
        class_type=class_type,
    )


class LabQueuePresenceTests(LabQueueApiBase):
    def test_join_requires_a_present_status(self):
        self.assertEqual(self._join(BOB).status_code, 403)
        self._attend("student-1", LAB)
        self.assertEqual(self._join(ALICE).status_code, 201)

    def test_stale_presence_is_rejected_unless_overridden(self):
        self._attend("student-4", LAB, seconds_ago=300)
        self.assertEqual(self._join(DAN).status_code, 403)
        self._attend("student-4", LAB, override=True, seconds_ago=900)
        self.assertEqual(self._join(DAN).status_code, 201)

    def test_visiting_records_do_not_satisfy_the_home_check(self):
        db = self.SessionLocal()
        try:
            carol = db.get(User, "student-3")
            self._attend("student-3", LAB, makeup=True)
            with self.assertRaises(HTTPException) as raised:
                verify_student_present_in_session(db, carol, LAB, allow_makeup_visit=False)
            self.assertEqual(raised.exception.status_code, 403)
            self.assertIsNotNone(verify_student_present_in_session(db, carol, LAB, allow_makeup_visit=True))
        finally:
            db.close()


class LabQueueFlowTests(LabQueueApiBase):
    def test_note_is_required(self):
        self._attend("student-1", LAB)
        self.assertEqual(self._join(ALICE, note="   ").status_code, 422)

    def test_a_second_active_ticket_is_a_conflict(self):
        self._attend("student-1", LAB)
        self.assertEqual(self._join(ALICE).status_code, 201)
        self.assertEqual(self._join(ALICE).status_code, 409)

    def test_cancelled_ticket_rejoins_without_a_position_collision(self):
        self._attend("student-1", LAB)
        ticket_id = self._join(ALICE).json()["my_ticket"]["id"]
        self.assertEqual(self.client.delete(f"/api/queue/tickets/{ticket_id}", headers=ALICE).status_code, 200)
        self.assertEqual(self._join(ALICE).status_code, 201)
        db = self.SessionLocal()
        try:
            orders = sorted(t.position_order for t in db.query(LabQueueTicket).all())
        finally:
            db.close()
        self.assertEqual(orders, [1, 2])

    def test_only_the_owner_can_cancel_and_only_while_waiting(self):
        self._attend("student-1", LAB)
        ticket_id = self._join(ALICE).json()["my_ticket"]["id"]
        self.assertEqual(self.client.delete(f"/api/queue/tickets/{ticket_id}", headers=DAN).status_code, 403)
        self._next()
        self.assertEqual(self.client.delete(f"/api/queue/tickets/{ticket_id}", headers=ALICE).status_code, 409)

    def test_next_and_defer_follow_the_queue_order(self):
        self._attend("student-1", LAB)
        self._attend("student-3", LAB, makeup=True)
        self._attend("student-4", LAB)
        alice_ticket = self._join(ALICE).json()["my_ticket"]["id"]
        self._join(CAROL)
        self._join(DAN)

        self.assertEqual(self._next().json()["current_grading"]["student_id"], "student-1")
        deferred = self.client.post(f"/api/teacher/queue/tickets/{alice_ticket}/defer", headers=TEACHER)
        self.assertEqual(deferred.status_code, 200, deferred.text)
        self.assertIsNone(deferred.json()["current_grading"])
        self.assertEqual(deferred.json()["waiting"][-1]["student_id"], "student-1")
        self.assertEqual(deferred.json()["waiting"][-1]["deferred_count"], 1)

        self.assertEqual(self._next().json()["current_grading"]["student_id"], "student-3")
        self.assertEqual(self._next().json()["current_grading"]["student_id"], "student-4")
        self.assertEqual(self._next().json()["current_grading"]["student_id"], "student-1")

    def test_next_grades_the_student_in_the_lab_matrix(self):
        self._attend("student-1", LAB)
        self._join(ALICE, milestone_id="m-lab1")
        self._next()  # Alice is now being graded
        response = self._next({"milestone_id": "m-lab1", "raw_score": 8})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertIsNone(response.json()["current_grading"])

        db = self.SessionLocal()
        try:
            grade = db.query(LabCheckpointGrade).filter_by(student_id="student-1", milestone_id="m-lab1").one()
            self.assertEqual(grade.raw_score, 8.0)
            self.assertEqual(grade.submitted_week, 6)
            self.assertEqual(grade.weeks_late, 4)  # due week 2, submitted week 6
            self.assertEqual(grade.penalty_applied, 4.0)
            self.assertEqual(grade.final_score, 4.0)
            self.assertEqual(grade.graded_by_teacher_id, "teacher-1")
            self.assertEqual(grade.class_session_id, LAB)
        finally:
            db.close()

    def test_grade_above_the_maximum_changes_nothing(self):
        self._attend("student-1", LAB)
        self._join(ALICE, milestone_id="m-lab1")
        self._next()
        response = self._next({"milestone_id": "m-lab1", "raw_score": 11})
        self.assertEqual(response.status_code, 422)
        snapshot = self._queue().json()
        self.assertEqual(snapshot["current_grading"]["student_id"], "student-1")
        db = self.SessionLocal()
        try:
            self.assertEqual(db.query(LabCheckpointGrade).count(), 0)
        finally:
            db.close()

    def test_complete_finishes_without_calling_the_next_student(self):
        self._attend("student-1", LAB)
        self._attend("student-4", LAB)
        alice_ticket = self._join(ALICE).json()["my_ticket"]["id"]
        self._join(DAN)
        response = self.client.post(f"/api/teacher/queue/tickets/{alice_ticket}/complete", headers=TEACHER)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertIsNone(response.json()["current_grading"])
        self.assertEqual(response.json()["waiting"][0]["student_id"], "student-4")
        self.assertEqual(response.json()["recent_done"][0]["status"], "done")

    def test_other_teachers_cannot_call_students(self):
        self._attend("student-1", LAB)
        self._join(ALICE)
        self.assertEqual(self.client.post(f"/api/teacher/queue/{LAB}/next", headers=OTHER_TEACHER).status_code, 403)

    def test_non_lab_sessions_have_no_queue(self):
        self._attend("student-1", "s-curs")
        self.assertEqual(self._join(ALICE, class_id="s-curs").status_code, 400)

    def test_attachment_must_be_the_students_own_upload(self):
        self._attend("student-1", LAB)
        self._attend("student-4", LAB)
        db = self.SessionLocal()
        try:
            db.add(
                StoredFile(
                    id="file-dan",
                    uploader_id="student-4",
                    original_filename="dan.pdf",
                    stored_filename="file-dan_dan.pdf",
                    content_type="application/pdf",
                    size_bytes=10,
                )
            )
            db.commit()
        finally:
            db.close()
        self.assertEqual(self._join(ALICE, attachment_file_id="file-dan").status_code, 403)
        self.assertEqual(self._join(DAN, attachment_file_id="file-dan").status_code, 201)


class LabQueueVisitingTests(LabQueueApiBase):
    def test_visiting_labs_list_only_other_groups(self):
        alice = self.client.get("/api/student/visiting-labs", headers=ALICE).json()
        self.assertEqual([item["class_id"] for item in alice], ["s-lab-934"])
        carol = self.client.get("/api/student/visiting-labs", headers=CAROL).json()
        self.assertEqual([item["class_id"] for item in carol], [LAB])
        self.assertFalse(carol[0]["already_checked_in"])

    def test_checkin_outside_the_room_records_nothing(self):
        response = self.client.post(
            "/api/student/visiting-checkin",
            json={"class_id": LAB, "user_lat": FAR_LAT, "user_lng": FAR_LNG},
            headers=CAROL,
        )
        self.assertEqual(response.status_code, 403)
        body = response.json()
        self.assertEqual(body["detail"], "You must be inside the visiting lab room to check in")
        self.assertGreater(body["distance_meters"], 100)
        self.assertEqual(body["radius_meters"], 100.0)
        db = self.SessionLocal()
        try:
            self.assertEqual(db.query(AttendanceRecord).filter_by(user_id="student-3").count(), 0)
        finally:
            db.close()

    def test_checkin_inside_the_room_lets_the_visitor_join_and_shows_the_badge(self):
        response = self.client.post(
            "/api/student/visiting-checkin",
            json={"class_id": LAB, "user_lat": ROOM_LAT, "user_lng": ROOM_LNG},
            headers=CAROL,
        )
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["status"], "Present")

        labs = self.client.get("/api/student/visiting-labs", headers=CAROL).json()
        self.assertTrue(labs[0]["already_checked_in"])

        joined = self._join(CAROL)
        self.assertEqual(joined.status_code, 201, joined.text)
        self.assertTrue(joined.json()["my_ticket"]["is_makeup_visit"])

        roster = self.client.get(f"/api/teacher/roster/{LAB}", headers=TEACHER).json()
        carol_row = next(row for row in roster if row["student_id"] == "student-3")
        self.assertTrue(carol_row["is_visitor"])

    def test_own_group_lab_must_use_the_regular_checkin(self):
        response = self.client.post(
            "/api/student/visiting-checkin",
            json={"class_id": LAB, "user_lat": ROOM_LAT, "user_lng": ROOM_LNG},
            headers=ALICE,
        )
        self.assertEqual(response.status_code, 409)


class LabQueueVisibilityTests(LabQueueApiBase):
    def test_students_see_only_their_own_identity_and_note(self):
        self._attend("student-1", LAB)
        self._attend("student-4", LAB)
        self._join(ALICE, note="Alice's note")
        self._join(DAN, note="Dan's note")

        for_dan = self._queue(DAN).json()
        dan_view = for_dan["waiting"][1]
        alice_view = for_dan["waiting"][0]
        self.assertTrue(dan_view["is_mine"])
        self.assertEqual(dan_view["note"], "Dan's note")
        self.assertIsNone(alice_view["note"])
        self.assertIsNone(alice_view["student_name"])
        self.assertIsNone(alice_view["student_id"])
        self.assertEqual(alice_view["queue_position"], 1)

        for_teacher = self._queue().json()
        self.assertEqual(for_teacher["waiting"][0]["note"], "Alice's note")
        self.assertEqual(for_teacher["waiting"][0]["student_name"], "Alice Doe")

    def test_students_outside_the_class_cannot_view_the_queue(self):
        self.assertEqual(self._queue(BOB).status_code, 403)


class LabQueueWebSocketTests(LabQueueApiBase):
    def test_teacher_sees_updates_and_the_called_student_gets_queue_called(self):
        self._attend("student-1", LAB)
        with authed_ws(self.client, f"/ws/session/{LAB}", "teacher-1") as teacher_ws, \
                authed_ws(self.client, "/ws/user", "student-1") as alice_ws:
            joined = self._join(ALICE)
            self.assertEqual(joined.status_code, 201)
            ticket_id = joined.json()["my_ticket"]["id"]
            self.assertEqual(teacher_ws.receive_json()["type"], "queue.updated")

            self.assertEqual(self._next().status_code, 200)
            called = alice_ws.receive_json()
            self.assertEqual(called["type"], "queue.called")
            self.assertEqual(called["payload"]["ticket_id"], ticket_id)
            self.assertEqual(called["payload"]["subject"], SUBJECT)
            self.assertEqual(teacher_ws.receive_json()["type"], "queue.updated")


if __name__ == "__main__":
    unittest.main()
