import unittest
from datetime import datetime
from types import SimpleNamespace
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from database import Base, get_db
from lab_matrix import calculate_final_grade, penalty_source_for
from main import app
from models import ClassSession, User
from auth_support import bearer_value

TEACHER = {"Authorization": bearer_value("teacher-1")}  # teaches Baze de date to 933/1
OTHER_TEACHER = {"Authorization": bearer_value("teacher-2")}  # teaches Baze de date to 934/1
OUTSIDER_TEACHER = {"Authorization": bearer_value("teacher-3")}  # teaches Algoritmi only
STUDENT = {"Authorization": bearer_value("student-1")}
OTHER_STUDENT = {"Authorization": bearer_value("student-2")}

SUBJECT = "Baze de date"
GROUP = "933/1"


def _engine():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    return engine


def _lab_session(session_id, subject, group, teacher_name):
    return ClassSession(
        id=session_id,
        subject=subject,
        start_time=datetime.fromisoformat("2026-11-02T08:00:00+00:00"),
        end_time=datetime.fromisoformat("2026-11-02T10:00:00+00:00"),
        building_name="Univ Dimitrie Cantemir",
        target_lat=46.7729,
        target_lng=23.6213,
        radius_meters=100.0,
        required_group=group,
        is_optional=False,
        room="DC508",
        teacher_name=teacher_name,
        frequency="",
        class_type="Laborator",
    )


class LabMatrixApiBase(unittest.TestCase):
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
        # The current teaching week is date-dependent; pin it so tests stay deterministic.
        self.week_patch = patch("main._current_teaching_week", return_value=6)
        self.week_patch.start()
        self.semester_patch = patch("main.get_semester_weeks", return_value=14)
        self.semester_patch.start()

        db = self.SessionLocal()
        try:
            db.add_all(
                [
                    User(id="teacher-1", name="Grigoreta Cojocar", role="teacher", group="", optionals=[]),
                    User(id="teacher-2", name="Ion Popescu", role="teacher", group="", optionals=[]),
                    User(id="teacher-3", name="Ana Ilie", role="teacher", group="", optionals=[]),
                    User(id="student-1", name="Alice Doe", role="student", group="933/1", optionals=[]),
                    User(id="student-2", name="Bob Roe", role="student", group="933/2", optionals=[]),
                    User(id="student-3", name="Carol Vale", role="student", group="934/1", optionals=[]),
                    _lab_session("s-lab", SUBJECT, "933/1", "Grigoreta Cojocar"),
                    _lab_session("s-lab-934", SUBJECT, "934/1", "Ion Popescu"),
                    _lab_session("s-algo", "Algoritmi", "933/1", "Ana Ilie"),
                ]
            )
            db.commit()
        finally:
            db.close()

    def tearDown(self):
        self.semester_patch.stop()
        self.week_patch.stop()
        self.year_patch.stop()
        app.dependency_overrides.clear()

    def matrix(self, headers=TEACHER, subject=SUBJECT, group=GROUP, **params):
        response = self.client.get(
            "/api/teacher/lab-matrix",
            params={"subject": subject, "group": group, **params},
            headers=headers,
        )
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def milestone_id(self, title):
        return next(m["id"] for m in self.matrix()["milestones"] if m["title"] == title)

    def grade(self, milestone_id, student_id="student-1", headers=TEACHER, **body):
        payload = {"milestone_id": milestone_id, "student_id": student_id, **body}
        return self.client.put("/api/teacher/lab-matrix/grade", json=payload, headers=headers)

    def set_milestones(self, milestones, headers=TEACHER, subject=SUBJECT, group=GROUP):
        return self.client.put(
            "/api/teacher/lab-matrix/milestones",
            json={"subject": subject, "group_scope": group, "milestones": milestones},
            headers=headers,
        )

    def default_milestones_payload(self):
        """The current matrix, in the shape the milestones endpoint expects."""
        return [
            {
                "id": m["id"],
                "title": m["title"],
                "max_points": m["max_points"],
                "due_week": m["due_week"],
                "penalty_per_week": m["penalty_per_week"],
                "max_penalty": m["max_penalty"],
            }
            for m in self.matrix()["milestones"]
        ]

    def student_progress(self, headers=STUDENT):
        response = self.client.get("/api/student/lab-progress", headers=headers)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()


class TestMatrixSetup(LabMatrixApiBase):
    def test_first_fetch_creates_lab_1_to_7_with_default_weeks(self):
        body = self.matrix()
        titles = [m["title"] for m in body["milestones"]]
        self.assertEqual(titles, [f"Lab {i}" for i in range(1, 8)])
        self.assertEqual([m["due_week"] for m in body["milestones"]], [2, 4, 6, 8, 10, 12, 14])
        self.assertTrue(all(m["max_points"] == 10.0 for m in body["milestones"]))
        self.assertTrue(all(m["penalty_per_week"] == 1.0 for m in body["milestones"]))
        self.assertEqual(body["current_teaching_week"], 6)
        self.assertEqual(body["rows"][0]["max_possible_score"], 70.0)

    def test_auto_init_false_does_not_create_milestones(self):
        body = self.matrix(auto_init=False)
        self.assertEqual(body["milestones"], [])

    def test_matrix_is_limited_to_subjects_the_teacher_teaches(self):
        response = self.client.get(
            "/api/teacher/lab-matrix",
            params={"subject": SUBJECT, "group": GROUP},
            headers=OUTSIDER_TEACHER,
        )
        self.assertEqual(response.status_code, 403, response.text)

    def test_rows_include_students_of_the_scope(self):
        names = [row["student_name"] for row in self.matrix()["rows"]]
        self.assertEqual(names, ["Alice Doe"])

    def test_customised_milestones_persist(self):
        milestones = self.default_milestones_payload()
        for milestone in milestones:
            milestone["penalty_per_week"] = 2.0
        milestones.append({"title": "Lab 8", "max_points": 12, "due_week": 14, "penalty_per_week": 2.0})

        response = self.set_milestones(milestones)
        self.assertEqual(response.status_code, 200, response.text)
        body = response.json()
        self.assertEqual(len(body["milestones"]), 8)
        self.assertEqual(body["milestones"][-1]["title"], "Lab 8")
        self.assertEqual(body["milestones"][-1]["max_points"], 12)

        again = self.matrix()["milestones"]
        self.assertEqual(len(again), 8)
        self.assertTrue(all(m["penalty_per_week"] == 2.0 for m in again))

    def test_blank_title_is_rejected(self):
        response = self.set_milestones([{"title": "   ", "max_points": 10, "penalty_per_week": 1}])
        self.assertEqual(response.status_code, 422, response.text)


class TestGrading(LabMatrixApiBase):
    def test_on_time_grade_keeps_the_full_score(self):
        lab1 = self.milestone_id("Lab 1")
        response = self.grade(lab1, raw_score=10, submitted_week=2)
        self.assertEqual(response.status_code, 200, response.text)
        grade = response.json()["grade"]
        self.assertEqual(grade["weeks_late"], 0)
        self.assertEqual(grade["penalty_applied"], 0)
        self.assertEqual(grade["final_score"], 10)
        self.assertEqual(response.json()["total_score"], 10)

    def test_late_grade_applies_the_weekly_penalty_and_waiver_restores_it(self):
        lab1 = self.milestone_id("Lab 1")
        self.assertEqual(self.set_milestones(self._with_rule(lab1, due_week=4, penalty=1.5)).status_code, 200)

        late = self.grade(lab1, raw_score=10, submitted_week=6).json()["grade"]
        self.assertEqual(late["weeks_late"], 2)
        self.assertEqual(late["penalty_applied"], 3.0)
        self.assertEqual(late["final_score"], 7.0)
        self.assertEqual(late["penalty_source"], "auto")

        waived = self.grade(lab1, raw_score=10, submitted_week=6, penalty_waived=True).json()
        self.assertEqual(waived["grade"]["penalty_applied"], 0)
        self.assertEqual(waived["grade"]["final_score"], 10)
        self.assertEqual(waived["grade"]["penalty_source"], "waived")
        self.assertEqual(waived["total_score"], 10)

    def test_manual_penalty_overrides_the_rule(self):
        lab1 = self.milestone_id("Lab 1")
        self.set_milestones(self._with_rule(lab1, due_week=2, penalty=2.0))
        grade = self.grade(lab1, raw_score=9, submitted_week=6, manual_penalty=1.0).json()["grade"]
        self.assertEqual(grade["weeks_late"], 4)  # due week 2, submitted week 6; the manual value wins anyway
        self.assertEqual(grade["penalty_applied"], 1.0)
        self.assertEqual(grade["final_score"], 8.0)
        self.assertEqual(grade["penalty_source"], "manual")

    def test_submitted_week_defaults_to_the_current_teaching_week(self):
        lab1 = self.milestone_id("Lab 1")
        grade = self.grade(lab1, raw_score=10).json()["grade"]
        self.assertEqual(grade["submitted_week"], 6)
        self.assertEqual(grade["weeks_late"], 4)  # due week 2

    def test_raw_score_above_the_maximum_is_rejected(self):
        response = self.grade(self.milestone_id("Lab 1"), raw_score=11)
        self.assertEqual(response.status_code, 422, response.text)

    def test_teacher_of_another_group_can_grade_a_visiting_student(self):
        lab1 = self.milestone_id("Lab 1")
        # student-2 is in 933/2; teacher-2 teaches Baze de date to 934/1 and may still grade the cell.
        response = self.grade(lab1, student_id="student-2", headers=OTHER_TEACHER, raw_score=8, submitted_week=2)
        self.assertEqual(response.status_code, 200, response.text)
        rows = {row["student_name"]: row for row in self.matrix()["rows"]}
        self.assertIn("Bob Roe", rows)
        self.assertEqual(rows["Bob Roe"]["total_score"], 8)

    def test_teacher_who_does_not_teach_the_subject_cannot_grade(self):
        response = self.grade(self.milestone_id("Lab 1"), headers=OUTSIDER_TEACHER, raw_score=5)
        self.assertEqual(response.status_code, 403, response.text)

    def test_student_cannot_grade(self):
        response = self.grade(self.milestone_id("Lab 1"), headers=STUDENT, raw_score=5)
        self.assertEqual(response.status_code, 403, response.text)

    def test_unknown_milestone_is_not_found(self):
        response = self.grade("missing", raw_score=5)
        self.assertEqual(response.status_code, 404, response.text)

    def test_regrading_replaces_the_cell(self):
        lab1 = self.milestone_id("Lab 1")
        self.grade(lab1, raw_score=5, submitted_week=2)
        self.grade(lab1, raw_score=9, submitted_week=2)
        cells = [row for row in self.matrix()["rows"] if row["student_name"] == "Alice Doe"][0]
        self.assertEqual(len(cells["grades_by_milestone"]), 1)
        self.assertEqual(cells["total_score"], 9)

    def _with_rule(self, milestone_id, due_week, penalty):
        milestones = self.default_milestones_payload()
        for milestone in milestones:
            if milestone["id"] == milestone_id:
                milestone["due_week"] = due_week
                milestone["penalty_per_week"] = penalty
        return milestones


class TestPenaltyRecalculation(LabMatrixApiBase):
    def test_changing_the_penalty_recalculates_auto_rows_only(self):
        lab1 = self.milestone_id("Lab 1")
        self.grade(lab1, raw_score=10, submitted_week=6)  # auto: 4 weeks late, 4 pts
        self.grade(lab1, student_id="student-3", headers=OTHER_TEACHER, raw_score=10, submitted_week=6, manual_penalty=1.0)
        self.grade(lab1, student_id="student-2", headers=OTHER_TEACHER, raw_score=10, submitted_week=6, penalty_waived=True)

        milestones = self.default_milestones_payload()
        for milestone in milestones:
            if milestone["id"] == lab1:
                milestone["penalty_per_week"] = 0.5
        response = self.set_milestones(milestones)
        self.assertEqual(response.status_code, 200, response.text)
        result = response.json()
        self.assertEqual(result["recalculated"], 1)
        self.assertEqual(result["skipped_manual"], 1)
        self.assertEqual(result["skipped_waived"], 1)

        alice = [row for row in self.matrix()["rows"] if row["student_name"] == "Alice Doe"][0]
        grade = alice["grades_by_milestone"][lab1]
        self.assertEqual(grade["penalty_applied"], 2.0)
        self.assertEqual(grade["final_score"], 8.0)

    def test_removing_a_milestone_with_grades_is_a_conflict(self):
        lab1 = self.milestone_id("Lab 1")
        self.grade(lab1, raw_score=5, submitted_week=2)
        milestones = [m for m in self.default_milestones_payload() if m["id"] != lab1]
        response = self.set_milestones(milestones)
        self.assertEqual(response.status_code, 409, response.text)
        self.assertIn("Lab 1", response.json()["detail"])
        self.assertIn(lab1, [m["id"] for m in self.matrix()["milestones"]])

    def test_removing_an_empty_milestone_works(self):
        lab7 = self.milestone_id("Lab 7")
        milestones = [m for m in self.default_milestones_payload() if m["id"] != lab7]
        response = self.set_milestones(milestones)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(len(self.matrix()["milestones"]), 6)

    def test_lowering_the_maximum_below_a_score_is_a_conflict(self):
        lab1 = self.milestone_id("Lab 1")
        self.grade(lab1, raw_score=9, submitted_week=2)
        milestones = self.default_milestones_payload()
        for milestone in milestones:
            if milestone["id"] == lab1:
                milestone["max_points"] = 8
        response = self.set_milestones(milestones)
        self.assertEqual(response.status_code, 409, response.text)
        self.assertEqual(self.matrix()["milestones"][0]["max_points"], 10.0)


class TestStudentView(LabMatrixApiBase):
    def test_student_sees_their_progress_by_subject(self):
        lab1 = self.milestone_id("Lab 1")
        lab2 = self.milestone_id("Lab 2")
        self.grade(lab1, raw_score=10, submitted_week=2, status="completed", feedback="Clean code")
        self.grade(lab2, raw_score=6, submitted_week=6, status="in_progress")

        progress = self.student_progress()
        self.assertEqual(len(progress), 1)
        subject = progress[0]
        self.assertEqual(subject["subject"], SUBJECT)
        self.assertEqual(subject["milestone_count"], 7)
        self.assertEqual(subject["completed_count"], 1)
        self.assertEqual(subject["max_possible_score"], 70.0)
        # Lab 2: 6 pts, 2 weeks late (due week 4, submitted week 6), penalty 2.0 -> 4.0
        self.assertEqual(subject["total_score"], 14.0)
        graded = [m for m in subject["milestones"] if m["grade"] is not None]
        self.assertEqual(len(graded), 2)
        self.assertEqual(graded[0]["grade"]["feedback"], "Clean code")

    def test_student_does_not_see_other_students_grades(self):
        self.grade(self.milestone_id("Lab 1"), student_id="student-2", headers=OTHER_TEACHER, raw_score=10)
        progress = self.student_progress(headers=STUDENT)
        self.assertTrue(all(item["total_score"] == 0 for item in progress))

    def test_visiting_grades_appear_for_the_student(self):
        self.grade(self.milestone_id("Lab 1"), student_id="student-2", headers=OTHER_TEACHER, raw_score=7, submitted_week=2)
        progress = self.student_progress(headers=OTHER_STUDENT)
        self.assertEqual(len(progress), 1)
        self.assertEqual(progress[0]["total_score"], 7.0)

    def test_lab_points_feed_the_activity_totals(self):
        lab1 = self.milestone_id("Lab 1")
        self.grade(lab1, raw_score=10, submitted_week=2)
        self.grade(self.milestone_id("Lab 2"), raw_score=10, submitted_week=4)

        response = self.client.get("/api/student/activity-scores", headers=STUDENT)
        self.assertEqual(response.status_code, 200, response.text)
        row = next(item for item in response.json() if item["subject"] == SUBJECT)
        self.assertEqual(row["lab_total"], 20.0)
        self.assertEqual(row["bonus_total"], 0.0)
        self.assertEqual(row["continuous_total"], 20.0)

    def test_teacher_cannot_read_the_student_progress(self):
        response = self.client.get("/api/student/lab-progress", headers=TEACHER)
        self.assertEqual(response.status_code, 403, response.text)


class TestLabRules(unittest.TestCase):
    def _milestone(self, due_week=4, penalty_per_week=1.5, max_penalty=None):
        return SimpleNamespace(due_week=due_week, penalty_per_week=penalty_per_week, max_penalty=max_penalty)

    def test_late_penalty_is_capped_by_max_penalty(self):
        milestone = self._milestone(due_week=2, penalty_per_week=2.0, max_penalty=3.0)
        late, penalty, final = calculate_final_grade(milestone, 10, 8, False)
        self.assertEqual((late, penalty, final), (6, 3.0, 7.0))

    def test_final_score_never_goes_below_zero(self):
        milestone = self._milestone(due_week=2, penalty_per_week=10.0)
        _, _, final = calculate_final_grade(milestone, 4, 6, False)
        self.assertEqual(final, 0.0)

    def test_no_raw_score_means_no_final_score(self):
        _, penalty, final = calculate_final_grade(self._milestone(), None, 6, False)
        self.assertIsNone(final)
        self.assertEqual(penalty, 3.0)

    def test_no_due_week_means_no_late_penalty(self):
        milestone = self._milestone(due_week=None)
        late, penalty, final = calculate_final_grade(milestone, 9, 12, False)
        self.assertEqual((late, penalty, final), (0, 0.0, 9.0))

    def test_waiver_beats_manual_penalty(self):
        _, penalty, final = calculate_final_grade(self._milestone(), 10, 6, True, manual_penalty=5.0)
        self.assertEqual((penalty, final), (0.0, 10.0))
        self.assertEqual(penalty_source_for(True, 5.0), "waived")
        self.assertEqual(penalty_source_for(False, 5.0), "manual")
        self.assertEqual(penalty_source_for(False, None), "auto")


if __name__ == "__main__":
    unittest.main()
