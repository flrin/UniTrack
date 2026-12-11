import unittest
import uuid
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from database import Base, get_db
from main import app
from models import AttendanceRecord, ClassSession, LivePoll, QuizResponse, User
from polls import option_counts, score_quiz, voter_hash
from schemas import PollCreatePayload
from auth_support import authed_ws, bearer_value

TEACHER = {"Authorization": bearer_value("teacher-1")}  # teaches s-curs and s-sem
OTHER_TEACHER = {"Authorization": bearer_value("teacher-2")}  # teaches nothing in these classes
ALICE = {"Authorization": bearer_value("student-1")}  # 933/1, Present in s-curs
BOB = {"Authorization": bearer_value("student-2")}  # 933/2, never checked in
CAROL = {"Authorization": bearer_value("student-3")}  # visiting only: a makeup record in s-sem
DAN = {"Authorization": bearer_value("student-4")}  # 933/1, Present in s-curs

CURS = "s-curs"
SEM = "s-sem"


def _session(session_id, class_type, now):
    return ClassSession(
        id=session_id,
        subject="Baze de date",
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


def _option(text, correct=False):
    return {"text": text, "is_correct": correct}


QUIZ_SINGLE = {
    "class_id": SEM,
    "mode": "quiz",
    "selection_mode": "single_choice",
    "question": "Which index is B-tree friendly?",
    "options": [_option("Hash", False), _option("B+ tree", True), _option("Heap", False)],
    "max_points": 2.0,
    "duration_seconds": 120,
}


class PollRulesTests(unittest.TestCase):
    def test_single_choice_is_all_or_nothing(self):
        self.assertEqual(score_quiz("single_choice", False, ["a"], ["a"], 2.0), (2.0, True))
        self.assertEqual(score_quiz("single_choice", False, ["a"], ["b"], 2.0), (0.0, False))

    def test_multi_choice_without_partial_credit_is_all_or_nothing(self):
        self.assertEqual(score_quiz("multi_choice", False, ["a", "b"], ["a", "b"], 1.0), (1.0, True))
        self.assertEqual(score_quiz("multi_choice", False, ["a", "b"], ["a"], 1.0), (0.0, False))

    def test_partial_credit_subtracts_wrong_picks(self):
        # Two correct answers, one picked, no wrong ones: half the points.
        self.assertEqual(score_quiz("multi_choice", True, ["a", "b"], ["a"], 2.0), (1.0, False))
        # One right and one wrong cancel out.
        self.assertEqual(score_quiz("multi_choice", True, ["a", "b"], ["a", "c"], 2.0), (0.0, False))
        # Never negative.
        self.assertEqual(score_quiz("multi_choice", True, ["a"], ["b", "c"], 2.0), (0.0, False))

    def test_voter_hash_is_per_poll_and_per_student(self):
        self.assertEqual(voter_hash("p1", "s1"), voter_hash("p1", "s1"))
        self.assertNotEqual(voter_hash("p1", "s1"), voter_hash("p2", "s1"))
        self.assertNotEqual(voter_hash("p1", "s1"), voter_hash("p1", "s2"))

    def test_option_counts_count_each_respondent_once_per_option(self):
        counts, total = option_counts(["a", "b"], [["a", "a"], ["a", "b"], []])
        self.assertEqual(counts, {"a": 2, "b": 1})
        self.assertEqual(total, 3)

    def test_quiz_needs_a_correct_answer_and_is_never_anonymous(self):
        with self.assertRaises(ValidationError):
            PollCreatePayload(
                class_id=CURS,
                mode="quiz",
                question="Q",
                options=[_option("A"), _option("B")],
                max_points=1.0,
            )
        payload = PollCreatePayload(
            class_id=CURS,
            mode="quiz",
            question="Q",
            options=[_option("A", True), _option("B")],
            max_points=1.0,
            is_anonymous=True,
        )
        self.assertFalse(payload.is_anonymous)

    def test_poll_has_no_points_or_correct_answers(self):
        payload = PollCreatePayload(
            class_id=CURS,
            mode="poll",
            question="Q",
            options=[_option("A", True), _option("B")],
            max_points=5.0,
            partial_credit=True,
        )
        self.assertEqual(payload.max_points, 0.0)
        self.assertFalse(any(option.is_correct for option in payload.options))
        self.assertFalse(payload.partial_credit)


class PollApiBase(unittest.TestCase):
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

    def _create(self, body, headers=TEACHER):
        return self.client.post("/api/teacher/polls", json=body, headers=headers)

    def _respond(self, poll_id, option_ids, headers=ALICE):
        return self.client.post(f"/api/polls/{poll_id}/respond", json={"option_ids": option_ids}, headers=headers)

    def _options(self, poll):
        return {option["text"]: option["id"] for option in poll["options"]}

    def _db_poll(self, poll_id):
        db = self.SessionLocal()
        try:
            return db.get(LivePoll, poll_id)
        finally:
            db.close()


class PollFlowTests(PollApiBase):
    def test_teacher_creates_a_poll_and_only_assigned_teachers_can(self):
        body = {
            "class_id": CURS,
            "mode": "poll",
            "question": "Which topic next week?",
            "options": [_option("Indexes"), _option("Transactions")],
            "duration_seconds": 60,
        }
        created = self._create(body)
        self.assertEqual(created.status_code, 201, created.text)
        self.assertTrue(created.json()["is_anonymous"])
        self.assertIsNotNone(created.json()["expires_at"])
        self.assertEqual(self._create(body, headers=OTHER_TEACHER).status_code, 403)

    def test_quiz_hides_answers_and_counts_until_it_closes(self):
        quiz = self._create(QUIZ_SINGLE).json()
        self.assertFalse(quiz["is_anonymous"])
        self.assertTrue(quiz["results_visible"])  # the teacher sees the breakdown
        self.assertTrue(any(option["is_correct"] for option in quiz["options"]))  # the teacher sees answers

        student_view = self.client.get(f"/api/sessions/{SEM}/polls", headers=ALICE).json()[0]
        self.assertTrue(all(option["is_correct"] is None for option in student_view["options"]))
        self.assertTrue(all(option["count"] == 0 for option in student_view["options"]))

    def test_visiting_and_absent_students_cannot_respond(self):
        poll = self._create({**QUIZ_SINGLE, "class_id": CURS}).json()
        self.assertEqual(self._respond(poll["id"], [poll["options"][0]["id"]], headers=BOB).status_code, 403)
        self._attend("student-2", CURS, status="Left Early")
        self.assertEqual(self._respond(poll["id"], [poll["options"][0]["id"]], headers=BOB).status_code, 403)

    def test_a_student_answers_once_and_sees_the_score_after_close(self):
        poll = self._create({**QUIZ_SINGLE, "class_id": CURS}).json()
        correct = self._options(poll)["B+ tree"]
        first = self._respond(poll["id"], [correct])
        self.assertEqual(first.status_code, 200, first.text)
        self.assertIsNone(first.json()["my_response"]["points_earned"])
        self.assertEqual(self._respond(poll["id"], [correct]).status_code, 409)

        closed = self.client.post(f"/api/teacher/polls/{poll['id']}/close", headers=TEACHER).json()
        self.assertEqual(closed["status"], "closed")
        mine = self.client.get(f"/api/sessions/{CURS}/polls", headers=ALICE).json()[0]
        self.assertEqual(mine["my_response"]["points_earned"], 2.0)
        self.assertTrue(mine["my_response"]["is_correct"])
        self.assertTrue(any(option["is_correct"] for option in mine["options"]))

    def test_an_expired_timer_rejects_late_answers(self):
        poll = self._create({**QUIZ_SINGLE, "class_id": CURS, "duration_seconds": 60}).json()
        db = self.SessionLocal()
        try:
            row = db.get(LivePoll, poll["id"])
            row.expires_at = datetime.now(timezone.utc) - timedelta(seconds=5)
            db.commit()
        finally:
            db.close()
        response = self._respond(poll["id"], [poll["options"][0]["id"]])
        self.assertEqual(response.status_code, 409)
        self.assertEqual(self._db_poll(poll["id"]).status, "closed")

    def test_partial_credit_scores_correct_minus_wrong(self):
        body = {
            "class_id": CURS,
            "mode": "quiz",
            "selection_mode": "multi_choice",
            "partial_credit": True,
            "question": "Pick the ACID properties",
            "options": [_option("Atomicity", True), _option("Consistency", True), _option("Speed")],
            "max_points": 2.0,
        }
        poll = self._create(body).json()
        ids = self._options(poll)
        self._respond(poll["id"], [ids["Atomicity"]])
        self.client.post(f"/api/teacher/polls/{poll['id']}/close", headers=TEACHER)
        rows = self._db_rows(poll["id"])
        self.assertEqual(rows[0].points_earned, 1.0)

    def test_anonymous_poll_hides_the_student_but_blocks_a_second_vote(self):
        poll = self._create({
            "class_id": CURS,
            "mode": "poll",
            "question": "Pace?",
            "options": [_option("Too fast"), _option("Fine")],
            "is_anonymous": True,
        }).json()
        option = poll["options"][1]["id"]
        self.assertEqual(self._respond(poll["id"], [option]).status_code, 200)
        self.assertEqual(self._respond(poll["id"], [option]).status_code, 409)
        rows = self._db_rows(poll["id"])
        self.assertEqual(len(rows), 1)
        self.assertIsNone(rows[0].user_id)
        results = self.client.get(f"/api/teacher/polls/{poll['id']}/results", headers=TEACHER).json()
        self.assertEqual(results["responses"], [])
        self.assertEqual(results["poll"]["total_responses"], 1)

    def test_teacher_results_name_the_students_of_a_graded_quiz(self):
        poll = self._create({**QUIZ_SINGLE, "class_id": CURS}).json()
        self._respond(poll["id"], [self._options(poll)["Hash"]])
        results = self.client.get(f"/api/teacher/polls/{poll['id']}/results", headers=TEACHER).json()
        self.assertEqual(results["responses"][0]["student_name"], "Alice Doe")
        self.assertEqual(results["responses"][0]["points_earned"], 0.0)

    def test_quiz_points_roll_into_the_subject_total_only_after_close(self):
        poll = self._create({**QUIZ_SINGLE, "class_id": CURS}).json()
        self._respond(poll["id"], [self._options(poll)["B+ tree"]])
        before = self.client.get("/api/student/activity-scores", headers=ALICE).json()[0]
        self.assertEqual(before["quiz_total"], 0.0)

        self.client.post(f"/api/teacher/polls/{poll['id']}/close", headers=TEACHER)
        after = self.client.get("/api/student/activity-scores", headers=ALICE).json()[0]
        self.assertEqual(after["quiz_total"], 2.0)
        self.assertEqual(after["continuous_total"], 2.0)
        self.assertEqual(after["quiz_entries"][0]["points_earned"], 2.0)

    def test_extend_adds_time_and_reopens_only_recently_closed_quizzes(self):
        poll = self._create({**QUIZ_SINGLE, "class_id": CURS}).json()
        extended = self.client.post(
            f"/api/teacher/polls/{poll['id']}/extend", json={"add_seconds": 30}, headers=TEACHER
        )
        self.assertEqual(extended.status_code, 200, extended.text)

        self.client.post(f"/api/teacher/polls/{poll['id']}/close", headers=TEACHER)
        reopened = self.client.post(
            f"/api/teacher/polls/{poll['id']}/extend", json={"add_seconds": 60}, headers=TEACHER
        )
        self.assertEqual(reopened.json()["status"], "open")

        db = self.SessionLocal()
        try:
            row = db.get(LivePoll, poll["id"])
            row.status = "closed"
            row.closed_at = datetime.now(timezone.utc) - timedelta(minutes=10)
            db.commit()
        finally:
            db.close()
        too_late = self.client.post(
            f"/api/teacher/polls/{poll['id']}/extend", json={"add_seconds": 60}, headers=TEACHER
        )
        self.assertEqual(too_late.status_code, 409)

    def _db_rows(self, poll_id):
        db = self.SessionLocal()
        try:
            return db.query(QuizResponse).filter(QuizResponse.poll_id == poll_id).all()
        finally:
            db.close()


class PollWebSocketTests(PollApiBase):
    def test_checked_in_students_are_told_when_a_poll_opens(self):
        with authed_ws(self.client, "/ws/user", "student-1") as alice_ws:
            created = self._create({
                "class_id": CURS,
                "mode": "poll",
                "question": "Ready?",
                "options": [_option("Yes"), _option("No")],
            })
            self.assertEqual(created.status_code, 201)
            event = alice_ws.receive_json()
        self.assertEqual(event["type"], "poll.opened")
        self.assertEqual(event["payload"]["poll_id"], created.json()["id"])
        self.assertNotIn("is_correct", event["payload"])


if __name__ == "__main__":
    unittest.main()
