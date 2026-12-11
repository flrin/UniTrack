import unittest
from datetime import datetime, timezone
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool
from starlette.websockets import WebSocketDisconnect

from database import Base, get_db
from main import app
from models import Classroom, ClassSession, RoomOccupancySlot, SessionBroadcast, User
from session_groups import canonical_session_id, get_sibling_session_ids
from ws_manager import make_envelope
from auth_support import authed_ws, bearer_value, session_for

TEACHER = {"Authorization": bearer_value("teacher-1")}
OTHER_TEACHER = {"Authorization": bearer_value("teacher-2")}
STUDENT = {"Authorization": bearer_value("student-1")}
OUTSIDER = {"Authorization": bearer_value("student-3")}

# Monday 9 Nov 2026, 10:00-12:00 Bucharest = 08:00-10:00 UTC.
LAB_START = "2026-11-09T08:00:00Z"
LAB_END = "2026-11-09T10:00:00Z"
DAY = "2026-11-09"
# 10:30 Bucharest, inside the lab.
DURING_LAB = "2026-11-09T08:30:00Z"


def _engine():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    return engine


def _session_row(session_id, subject, start, end, required_group, room, teacher_name, class_type):
    return ClassSession(
        id=session_id,
        subject=subject,
        start_time=datetime.fromisoformat(start.replace("Z", "+00:00")),
        end_time=datetime.fromisoformat(end.replace("Z", "+00:00")),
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


class BroadcastApiBase(unittest.TestCase):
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
                    User(id="student-3", name="Carol Vale", role="student", group="934/1", optionals=[]),
                    Classroom(room_code="DC508", building_name="Univ Dimitrie Cantemir, etaj 5",
                              building_group="Dimitrie Cantemir", target_lat=46.7729, target_lng=23.6213),
                    Classroom(room_code="DC504", building_name="Univ Dimitrie Cantemir, etaj 5",
                              building_group="Dimitrie Cantemir", target_lat=46.7730, target_lng=23.6215),
                    Classroom(room_code="D101", building_name="Univ Dimitrie Cantemir, etaj 1",
                              building_group="Dimitrie Cantemir", target_lat=46.7725, target_lng=23.6210),
                    # Template: DC508 is busy 10:00-12:00 on Mondays, as the scraped timetable says.
                    RoomOccupancySlot(id="tpl-lab", room_code="DC508", academic_year=2026, semester=1,
                                      day_of_week=0, start_minute=600, end_minute=720,
                                      frequency="", subject="Baze de date"),
                    _session_row("s-lab", "Baze de date", LAB_START, LAB_END, "933/1",
                                 "DC508", "Grigoreta Cojocar", "Laborator"),
                ]
            )
            db.commit()
        finally:
            db.close()

    def tearDown(self):
        self.year_patch.stop()
        app.dependency_overrides.clear()

    def post(self, body, headers=TEACHER):
        return self.client.post("/api/teacher/broadcasts", json=body, headers=headers)

    def schedule_item(self, class_id="s-lab", headers=STUDENT):
        response = self.client.get("/api/student/schedule", params={"date": DAY}, headers=headers)
        self.assertEqual(response.status_code, 200, response.text)
        return next(item for item in response.json() if item["class_id"] == class_id)

    def free_room_codes(self, at=DURING_LAB):
        response = self.client.get("/api/rooms/free", params={"at": at}, headers=STUDENT)
        self.assertEqual(response.status_code, 200, response.text)
        return {item["room_code"]: item for item in response.json()}

    def session_row(self, session_id="s-lab"):
        db = self.SessionLocal()
        try:
            return db.get(ClassSession, session_id).room
        finally:
            db.close()


class TestNoticesAndOverrides(BroadcastApiBase):
    def test_notice_only_room_text_does_not_move_the_class(self):
        response = self.post({
            "class_id": "s-lab",
            "category": "room_change",
            "message": "Moved to DC504 today",
            "apply_schedule_override": False,
            "new_room": "DC504",
        })
        self.assertEqual(response.status_code, 201, response.text)
        body = response.json()
        self.assertEqual(body["category"], "room_change")
        self.assertFalse(body["apply_schedule_override"])
        self.assertIsNone(body["new_room"])

        self.assertEqual(self.session_row(), "DC508")
        item = self.schedule_item()
        self.assertEqual(item["room"], "DC508")
        self.assertEqual(item["latest_broadcast"]["message"], "Moved to DC504 today")
        # Notice-only: DC504 stays free and DC508 stays busy.
        self.assertIn("DC504", self.free_room_codes())
        self.assertNotIn("DC508", self.free_room_codes())

    def test_structured_room_change_moves_schedule_geofence_and_occupancy(self):
        before = self.free_room_codes()
        self.assertNotIn("DC508", before)  # busy during the lab

        response = self.post({
            "class_id": "s-lab",
            "category": "room_change",
            "message": "Lab moves to DC504",
            "apply_schedule_override": True,
            "new_room": "DC504",
        })
        self.assertEqual(response.status_code, 201, response.text)

        item = self.schedule_item()
        self.assertEqual(item["room"], "DC504")
        self.assertEqual(item["scheduled_room"], "DC508", "the timetable room is kept alongside the override")
        self.assertEqual(item["target_lat"], 46.7730)
        self.assertEqual(item["target_lng"], 23.6215)
        self.assertEqual(self.session_row(), "DC508", "ClassSession rows are never rewritten")

        after = self.free_room_codes()
        self.assertIn("DC508", after)
        self.assertEqual(after["DC508"]["status"], "free_now")
        self.assertNotIn("DC504", after)

    def test_delayed_start_keeps_start_and_shifts_effective_times(self):
        response = self.post({
            "class_id": "s-lab",
            "category": "delayed_start",
            "message": "Starting 15 minutes late",
            "apply_schedule_override": True,
            "delay_minutes": 15,
        })
        self.assertEqual(response.status_code, 201, response.text)

        item = self.schedule_item()
        self.assertEqual(item["delay_minutes"], 15)
        self.assertTrue(item["start_time"].startswith("2026-11-09T08:00:00"))
        self.assertTrue(item["effective_start_time"].startswith("2026-11-09T08:15:00"))
        self.assertTrue(item["effective_end_time"].startswith("2026-11-09T10:15:00"))

    def test_cancellation_marks_the_class_and_blocks_check_in(self):
        response = self.post({
            "class_id": "s-lab",
            "category": "cancelled",
            "message": "No lab today",
            "apply_schedule_override": True,
        })
        self.assertEqual(response.status_code, 201, response.text)

        self.assertTrue(self.schedule_item()["is_cancelled"])
        self.assertIn("DC508", self.free_room_codes())

        checkin = self.client.post(
            "/api/student/checkin",
            json={"class_id": "s-lab", "user_lat": 46.7729, "user_lng": 23.6213},
            headers=STUDENT,
        )
        self.assertEqual(checkin.status_code, 409)

    def test_lecture_broadcast_from_a_sibling_reaches_every_subgroup(self):
        db = self.SessionLocal()
        try:
            db.add_all([
                _session_row("lec-a", "Algebra", LAB_START, LAB_END, "933/1", None, "Grigoreta Cojocar", "Curs"),
                _session_row("lec-b", "Algebra", LAB_START, LAB_END, "933/2", None, "Grigoreta Cojocar", "Curs"),
            ])
            db.commit()
            sibling_db = self.SessionLocal()
            try:
                row_b = sibling_db.get(ClassSession, "lec-b")
                self.assertEqual(canonical_session_id(sibling_db, row_b), "lec-a")
                self.assertEqual(get_sibling_session_ids(sibling_db, row_b), ["lec-a", "lec-b"])
            finally:
                sibling_db.close()
        finally:
            db.close()

        response = self.post({"class_id": "lec-b", "message": "Lecture hall changed", "category": "general"})
        self.assertEqual(response.status_code, 201, response.text)
        self.assertEqual(response.json()["class_session_id"], "lec-a")

        item = self.schedule_item(class_id="lec-a", headers=STUDENT)
        self.assertEqual(item["latest_broadcast"]["message"], "Lecture hall changed")
        # Student 2 is in the other subgroup and sees their own session row (lec-b).
        other = self.schedule_item(class_id="lec-b", headers={"Authorization": bearer_value("student-2")})
        self.assertEqual(other["latest_broadcast"]["message"], "Lecture hall changed")


class TestDeleteRules(BroadcastApiBase):
    def _move(self, room, message):
        response = self.post({
            "class_id": "s-lab",
            "category": "room_change",
            "message": message,
            "apply_schedule_override": True,
            "new_room": room,
        })
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()["id"]

    def test_deleting_the_newest_room_change_restores_the_previous_one(self):
        self._move("D101", "First move")
        newest = self._move("DC504", "Second move")
        self.assertEqual(self.schedule_item()["room"], "DC504")

        response = self.client.delete(f"/api/teacher/broadcasts/{newest}", headers=TEACHER)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertTrue(response.json()["reverted"])
        self.assertEqual(self.schedule_item()["room"], "D101")

    def test_deleting_an_older_room_change_leaves_the_current_room(self):
        older = self._move("D101", "First move")
        self._move("DC504", "Second move")

        response = self.client.delete(f"/api/teacher/broadcasts/{older}", headers=TEACHER)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertFalse(response.json()["reverted"])
        self.assertEqual(self.schedule_item()["room"], "DC504")

    def test_deleting_the_only_room_change_restores_the_scraped_room(self):
        only = self._move("DC504", "Move")
        self.client.delete(f"/api/teacher/broadcasts/{only}", headers=TEACHER)
        item = self.schedule_item()
        self.assertEqual(item["room"], "DC508")
        self.assertNotIn("DC508", self.free_room_codes())  # template busy slot is back

    def test_deleting_a_delay_keeps_start_and_restores_end(self):
        response = self.post({
            "class_id": "s-lab",
            "category": "delayed_start",
            "message": "Late",
            "apply_schedule_override": True,
            "delay_minutes": 30,
        })
        broadcast_id = response.json()["id"]
        self.assertEqual(self.schedule_item()["delay_minutes"], 30)

        deleted = self.client.delete(f"/api/teacher/broadcasts/{broadcast_id}", headers=TEACHER)
        self.assertTrue(deleted.json()["reverted"])
        item = self.schedule_item()
        self.assertEqual(item["delay_minutes"], 0)
        self.assertTrue(item["effective_end_time"].startswith("2026-11-09T10:00:00"))

    def test_deleted_broadcasts_disappear_from_lists(self):
        broadcast_id = self.post({"class_id": "s-lab", "message": "Hello class"}).json()["id"]
        listing = self.client.get("/api/teacher/broadcasts/s-lab", headers=TEACHER).json()
        self.assertEqual([item["id"] for item in listing], [broadcast_id])

        self.client.delete(f"/api/teacher/broadcasts/{broadcast_id}", headers=TEACHER)
        self.assertEqual(self.client.get("/api/teacher/broadcasts/s-lab", headers=TEACHER).json(), [])
        student_list = self.client.get("/api/student/broadcasts", headers=STUDENT).json()
        self.assertEqual(student_list, [])


class TestPermissionsAndValidation(BroadcastApiBase):
    def test_requires_a_teacher(self):
        response = self.post({"class_id": "s-lab", "message": "x"}, headers=STUDENT)
        self.assertEqual(response.status_code, 403)

    def test_requires_assignment_to_the_class(self):
        response = self.post({"class_id": "s-lab", "message": "x"}, headers=OTHER_TEACHER)
        self.assertEqual(response.status_code, 403)

    def test_unknown_session_is_404(self):
        response = self.post({"class_id": "missing", "message": "x"})
        self.assertEqual(response.status_code, 404)

    def test_override_rules(self):
        cases = [
            {"category": "room_change", "apply_schedule_override": True},  # no room
            {"category": "delayed_start", "apply_schedule_override": True},  # no delay
            {"category": "general", "apply_schedule_override": True},  # notices cannot override
            {"category": "cancelled", "apply_schedule_override": True, "delay_minutes": 5},
            {"category": "general", "message": "   "},
        ]
        for extra in cases:
            body = {"class_id": "s-lab", "message": "x", **extra}
            self.assertEqual(self.post(body).status_code, 422, extra)

    def test_unknown_room_is_rejected(self):
        response = self.post({
            "class_id": "s-lab",
            "category": "room_change",
            "message": "x",
            "apply_schedule_override": True,
            "new_room": "NOPE",
        })
        self.assertEqual(response.status_code, 422)

    def test_student_broadcast_list_shows_recent_items_only(self):
        self.post({"class_id": "s-lab", "message": "Recent"})
        db = self.SessionLocal()
        try:
            db.add(SessionBroadcast(
                id="old-1",
                class_session_id="s-lab",
                teacher_id="teacher-1",
                category="general",
                message="Ancient",
                apply_schedule_override=False,
                is_cancelled=False,
                created_at=datetime(2026, 10, 1, tzinfo=timezone.utc),
                is_deleted=False,
            ))
            db.commit()
        finally:
            db.close()
        messages = [item["message"] for item in self.client.get("/api/student/broadcasts", headers=STUDENT).json()]
        self.assertEqual(messages, ["Recent"])


class TestWebSockets(BroadcastApiBase):
    def test_user_channel_receives_broadcast_and_control_frames_work(self):
        with authed_ws(self.client, "/ws/user", "student-1") as ws:
            ws.send_json({"type": "ping"})
            self.assertEqual(ws.receive_json(), {"type": "pong"})

            response = self.post({"class_id": "s-lab", "message": "Live message", "category": "general"})
            self.assertEqual(response.status_code, 201, response.text)

            event = ws.receive_json()
        self.assertEqual(event["type"], "broadcast.created")
        self.assertEqual(event["class_id"], "s-lab")
        self.assertEqual(event["payload"]["message"], "Live message")
        self.assertIn("timestamp", event)

    def test_first_frame_auth_fallback(self):
        with self.client.websocket_connect("/ws/user") as ws:
            ws.send_json({"type": "auth", "token": session_for("student-1")})
            ws.send_json({"type": "ping"})
            self.assertEqual(ws.receive_json(), {"type": "pong"})

    def test_bad_token_is_closed_with_4001(self):
        with authed_ws(self.client, "/ws/user", "nobody") as ws:
            self.assertEqual(ws.receive_json()["type"], "error")
            with self.assertRaises(WebSocketDisconnect) as closed:
                ws.receive_json()
        self.assertEqual(closed.exception.code, 4001)

    def test_session_channel_rejects_students_outside_the_class(self):
        with authed_ws(self.client, "/ws/session/s-lab", "student-3") as ws:
            self.assertEqual(ws.receive_json()["detail"], "Forbidden")
            with self.assertRaises(WebSocketDisconnect) as closed:
                ws.receive_json()
        self.assertEqual(closed.exception.code, 4003)

    def test_session_channel_receives_events_and_delete_reverts(self):
        with authed_ws(self.client, "/ws/session/s-lab", "student-1") as ws:
            created = self.post({
                "class_id": "s-lab",
                "category": "cancelled",
                "message": "Cancelled",
                "apply_schedule_override": True,
            }).json()
            created_event = ws.receive_json()
            self.assertEqual(created_event["type"], "broadcast.created")
            self.assertTrue(created_event["payload"]["is_cancelled"])

            response = self.client.delete(f"/api/teacher/broadcasts/{created['id']}", headers=TEACHER)
            self.assertTrue(response.json()["reverted"])
            deleted_event = ws.receive_json()
        self.assertEqual(deleted_event["type"], "broadcast.deleted")
        self.assertTrue(deleted_event["payload"]["reverted"])


class TestEnvelope(unittest.TestCase):
    def test_envelope_shape(self):
        envelope = make_envelope("queue.updated", None, {"waiting_count": 2})
        self.assertEqual(set(envelope), {"type", "class_id", "payload", "timestamp"})
        self.assertIsNone(envelope["class_id"])
        self.assertTrue(envelope["timestamp"].endswith("Z"))


if __name__ == "__main__":
    unittest.main()
