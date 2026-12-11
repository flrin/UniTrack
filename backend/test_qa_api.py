import unittest
import uuid
from datetime import datetime, timedelta, timezone
from unittest.mock import patch
from urllib.parse import quote

from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from database import Base, get_db
from main import app
from models import AttendanceRecord, ClassSession, QAQuestion, QAUpvoteDigest, User
from polls import voter_hash
from qa import normalize_body, voter_digest, wall_sort_key
from schemas import QACreatePayload
from auth_support import authed_ws, bearer_value

TEACHER = {"Authorization": bearer_value("teacher-1")}  # teaches s-curs and s-sem
OTHER_TEACHER = {"Authorization": bearer_value("teacher-2")}  # teaches neither class
ALICE = {"Authorization": bearer_value("student-1")}  # 933/1, Present in s-curs
BOB = {"Authorization": bearer_value("student-2")}  # 933/2, never checked in
CAROL = {"Authorization": bearer_value("student-3")}  # visiting only: a makeup record in s-sem
DAN = {"Authorization": bearer_value("student-4")}  # 933/1, Present in s-curs

CURS = "s-curs"
SEM = "s-sem"
SUBJECT = "Baze de date"


def _session(session_id, class_type, now):
    return ClassSession(
        id=session_id,
        subject=SUBJECT,
        start_time=now - timedelta(minutes=30),
        end_time=now + timedelta(minutes=90),
        building_name="Univ Dimitrie Cantemir",
        target_lat=46.7729,
        target_lng=23.6213,
        radius_meters=100.0,
        required_group="933/1",
        is_optional=False,
        room="DC508",
        teacher_name="Grigoreta Cojocar",
        frequency="",
        class_type=class_type,
    )


class QARulesTests(unittest.TestCase):
    def test_body_is_stripped_and_length_checked(self):
        self.assertEqual(normalize_body("  What is a B-tree?  "), "What is a B-tree?")
        for too_short in ("", "   ", "ab"):
            with self.assertRaises(ValueError):
                normalize_body(too_short)
        with self.assertRaises(ValueError):
            normalize_body("x" * 501)

    def test_payload_validation_uses_the_same_rules(self):
        self.assertEqual(QACreatePayload(body="  ok? ").body, "ok?")
        with self.assertRaises(ValidationError):
            QACreatePayload(body=" a ")

    def test_digest_is_per_question_and_per_student_and_never_a_poll_hash(self):
        self.assertEqual(voter_digest("q1", "s1"), voter_digest("q1", "s1"))
        self.assertNotEqual(voter_digest("q1", "s1"), voter_digest("q2", "s1"))
        self.assertNotEqual(voter_digest("q1", "s1"), voter_digest("q1", "s2"))
        self.assertNotEqual(voter_digest("q1", "s1"), voter_hash("q1", "s1"))

    def test_question_table_has_no_author_column(self):
        columns = QAQuestion.__table__.columns.keys()
        self.assertFalse(any("user" in name or "author" in name for name in columns))
        foreign_tables = {fk.column.table.name for column in QAQuestion.__table__.columns for fk in column.foreign_keys}
        self.assertNotIn("users", foreign_tables)

    def test_wall_order_is_pinned_then_unanswered_then_votes_then_newest(self):
        t0 = datetime(2026, 12, 3, 9, 0, tzinfo=timezone.utc)
        answered_top = ("answered_top", False, True, 9, t0)
        pinned = ("pinned", True, True, 0, t0)
        older = ("older", False, False, 5, t0)
        newer = ("newer", False, False, 5, t0 + timedelta(hours=1))
        ordered = sorted(
            [answered_top, pinned, older, newer],
            key=lambda item: wall_sort_key(item[1], item[2], item[3], item[4]),
        )
        self.assertEqual([item[0] for item in ordered], ["pinned", "newer", "older", "answered_top"])


class QAApiBase(unittest.TestCase):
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
                    User(id="student-4", name="Dan Ion", role="student", group="933/1", optionals=[]),
                    _session(CURS, "Curs", now),
                    _session(SEM, "Seminar", now),
                ]
            )
            db.commit()
        finally:
            db.close()
        self._attend("student-1", CURS)
        self._attend("student-4", CURS)
        self._attend("student-3", SEM, makeup=True)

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

    def _ask(self, text, headers=ALICE, class_id=CURS):
        return self.client.post(f"/api/sessions/{class_id}/qa", json={"body": text}, headers=headers)

    def _upvote(self, question_id, headers=ALICE):
        return self.client.post(f"/api/qa/{question_id}/upvote", headers=headers)

    def _moderate(self, question_id, payload, headers=TEACHER):
        return self.client.patch(f"/api/teacher/qa/{question_id}", json=payload, headers=headers)

    def _wall(self, headers=ALICE, class_id=CURS, **params):
        return self.client.get(f"/api/sessions/{class_id}/qa", params=params, headers=headers)

    def _db_question(self, question_id):
        db = self.SessionLocal()
        try:
            return db.get(QAQuestion, question_id)
        finally:
            db.close()

    def _digest_count(self, question_id):
        db = self.SessionLocal()
        try:
            return db.query(QAUpvoteDigest).filter(QAUpvoteDigest.question_id == question_id).count()
        finally:
            db.close()


class QAFlowTests(QAApiBase):
    def test_present_student_posts_anonymously_and_the_author_counts_once(self):
        response = self._ask("What is a B-tree?")
        self.assertEqual(response.status_code, 201)
        body = response.json()
        self.assertEqual(body["upvote_count"], 1)
        self.assertTrue(body["has_upvoted"])
        for key in ("user_id", "author_id", "student_id", "student_name", "author"):
            self.assertNotIn(key, body)
        self.assertNotIn("Alice", response.text)
        self.assertEqual(self._digest_count(body["id"]), 1)
        self.assertEqual(self._db_question(body["id"]).class_session_id, CURS)

    def test_only_present_students_can_post_or_upvote(self):
        self.assertEqual(self._ask("Can I ask?", BOB).status_code, 403)
        self.assertEqual(self._ask("Visiting question", CAROL, class_id=SEM).status_code, 403)
        question = self._ask("Real question").json()
        self.assertEqual(self._upvote(question["id"], BOB).status_code, 403)
        self.assertEqual(self._upvote(question["id"], DAN).status_code, 200)

    def test_upvotes_toggle_and_each_student_counts_once(self):
        question_id = self._ask("Why is this?").json()["id"]
        first = self._upvote(question_id, DAN).json()
        self.assertEqual((first["upvote_count"], first["has_upvoted"]), (2, True))
        second = self._upvote(question_id, DAN).json()
        self.assertEqual((second["upvote_count"], second["has_upvoted"]), (1, False))
        third = self._upvote(question_id, DAN).json()
        self.assertEqual((third["upvote_count"], third["has_upvoted"]), (2, True))
        # The author's own upvote was recorded at posting, so pressing it removes it.
        author = self._upvote(question_id, ALICE).json()
        self.assertEqual((author["upvote_count"], author["has_upvoted"]), (1, False))
        # Only Dan's digest is left: the author's was removed by the unvote, and Dan's current upvote is the third press.
        self.assertEqual(self._digest_count(question_id), 1)

    def test_wall_shows_pinned_first_then_unanswered_then_by_votes(self):
        q1 = self._ask("Pinned one").json()["id"]
        q2 = self._ask("Quiet one").json()["id"]
        q3 = self._ask("Popular one").json()["id"]
        self._upvote(q3, DAN)
        self.assertEqual(self._moderate(q1, {"is_pinned": True}).status_code, 200)
        self.assertEqual(self._moderate(q3, {"is_answered": True}).status_code, 200)
        order = [item["id"] for item in self._wall().json()]
        self.assertEqual(order, [q1, q2, q3])

    def test_teacher_answers_pins_and_replies_but_other_teachers_cannot(self):
        question_id = self._ask("Explain joins").json()["id"]
        denied = self._moderate(question_id, {"is_answered": True}, headers=OTHER_TEACHER)
        self.assertEqual(denied.status_code, 403)

        updated = self._moderate(
            question_id,
            {"is_answered": True, "is_pinned": True, "teacher_reply": "  See slide 4.  "},
        )
        self.assertEqual(updated.status_code, 200)
        body = updated.json()
        self.assertTrue(body["is_answered"])
        self.assertTrue(body["is_pinned"])
        self.assertEqual(body["teacher_reply"], "See slide 4.")

        cleared = self._moderate(question_id, {"teacher_reply": None}).json()
        self.assertIsNone(cleared["teacher_reply"])
        self.assertTrue(cleared["is_answered"])  # fields not in the request stay as they were

    def test_hidden_questions_disappear_for_students_and_reject_upvotes(self):
        question_id = self._ask("Off topic").json()["id"]
        self._moderate(question_id, {"is_hidden": True})

        self.assertEqual(self._wall(ALICE).json(), [])
        teacher_view = self._wall(TEACHER, include_hidden="true").json()
        self.assertEqual([item["id"] for item in teacher_view], [question_id])
        self.assertTrue(teacher_view[0]["is_hidden"])
        self.assertEqual(self._upvote(question_id, DAN).status_code, 404)

        self._moderate(question_id, {"is_hidden": False})
        self.assertEqual([item["id"] for item in self._wall(ALICE).json()], [question_id])

    def test_only_classes_the_viewer_belongs_to_can_read_the_wall(self):
        self._ask("Hello")
        self.assertEqual(self._wall(ALICE).status_code, 200)
        self.assertEqual(self._wall(CAROL, class_id=SEM).status_code, 200)
        self.assertEqual(self._wall(BOB).status_code, 403)
        self.assertEqual(self._wall(OTHER_TEACHER).status_code, 403)

    def test_subject_archive_lists_visible_questions_by_day_newest_first(self):
        visible = self._ask("Kept").json()["id"]
        hidden = self._ask("Removed").json()["id"]
        self._moderate(hidden, {"is_hidden": True})

        db = self.SessionLocal()
        try:
            db.add(
                QAQuestion(
                    id=str(uuid.uuid4()),
                    class_session_id=CURS,
                    subject=SUBJECT,
                    body="Last month's question",
                    upvote_count=1,
                    is_answered=False,
                    is_pinned=False,
                    is_hidden=False,
                    created_at=datetime(2026, 11, 2, 9, 0, tzinfo=timezone.utc),
                )
            )
            db.commit()
        finally:
            db.close()

        response = self.client.get(f"/api/subjects/{quote(SUBJECT)}/qa-archive", headers=DAN)
        self.assertEqual(response.status_code, 200)
        days = response.json()
        self.assertEqual([day["session_date"] for day in days], [datetime.now(timezone.utc).date().isoformat(), "2026-11-02"])
        self.assertEqual([item["id"] for item in days[0]["questions"]], [visible])
        self.assertEqual([item["body"] for item in days[1]["questions"]], ["Last month's question"])


class QAWebSocketTests(QAApiBase):
    def test_the_class_channel_hears_posts_upvotes_and_moderation(self):
        with authed_ws(self.client, "/ws/session/s-curs", "student-1") as alice_ws:
            question = self._ask("Live?").json()
            created = alice_ws.receive_json()
            self._upvote(question["id"], DAN)
            upvoted = alice_ws.receive_json()
            self._moderate(question["id"], {"is_answered": True})
            updated = alice_ws.receive_json()

        self.assertEqual(created["type"], "qa.created")
        self.assertEqual(created["payload"]["id"], question["id"])
        self.assertNotIn("has_upvoted", created["payload"])
        self.assertNotIn("user_id", created["payload"])
        self.assertEqual(upvoted["type"], "qa.upvoted")
        self.assertEqual(upvoted["payload"], {"question_id": question["id"], "upvote_count": 2})
        self.assertEqual(updated["type"], "qa.updated")
        self.assertTrue(updated["payload"]["is_answered"])


if __name__ == "__main__":
    unittest.main()
