"""Lab milestone matrix (feature 08): default milestones, penalty math and grade recording.

`record_milestone_grade` is the entry point that feature 09 (lab demo queue) calls when a ticket is
graded. Functions here add or change rows but never commit; the caller owns the transaction.
"""

import uuid
from datetime import datetime, timezone
from typing import List, Optional, Tuple

from sqlalchemy import func
from sqlalchemy.orm import Session

from models import LabCheckpointGrade, LabMilestoneDefinition

DEFAULT_MILESTONE_COUNT = 7
DEFAULT_MAX_POINTS = 10.0
DEFAULT_PENALTY_PER_WEEK = 1.0
GRADE_STATUSES = ("not_submitted", "in_progress", "completed", "excused")


def _key(value: str) -> str:
    return value.strip().lower()


def list_milestones(db: Session, subject: str, group_scope: str) -> List[LabMilestoneDefinition]:
    return (
        db.query(LabMilestoneDefinition)
        .filter(
            func.lower(LabMilestoneDefinition.subject) == _key(subject),
            LabMilestoneDefinition.group_scope == group_scope.strip(),
        )
        .order_by(LabMilestoneDefinition.order_index)
        .all()
    )


def ensure_default_milestones(
    db: Session,
    teacher_id: str,
    subject: str,
    group_scope: str,
    semester_weeks: int,
) -> List[LabMilestoneDefinition]:
    """Creates Lab 1..Lab 7 for a (subject, group scope) that has no matrix yet. Due weeks are 2, 4, ... 14."""
    existing = list_milestones(db, subject, group_scope)
    if existing:
        return existing

    created: List[LabMilestoneDefinition] = []
    for index in range(1, DEFAULT_MILESTONE_COUNT + 1):
        row = LabMilestoneDefinition(
            id=str(uuid.uuid4()),
            teacher_id=teacher_id,
            subject=subject.strip(),
            group_scope=group_scope.strip(),
            order_index=index,
            title=f"Lab {index}",
            max_points=DEFAULT_MAX_POINTS,
            due_week=min(index * 2, semester_weeks),
            penalty_per_week=DEFAULT_PENALTY_PER_WEEK,
            max_penalty=None,
        )
        db.add(row)
        created.append(row)
    db.flush()
    return created


def weeks_late(due_week: Optional[int], submitted_week: Optional[int]) -> int:
    if due_week is None or submitted_week is None:
        return 0
    return max(0, submitted_week - due_week)


def penalty_source_for(penalty_waived: bool, manual_penalty: Optional[float]) -> str:
    if penalty_waived:
        return "waived"
    if manual_penalty is not None:
        return "manual"
    return "auto"


def calculate_final_grade(
    milestone: LabMilestoneDefinition,
    raw_score: Optional[float],
    submitted_week: Optional[int],
    penalty_waived: bool,
    manual_penalty: Optional[float] = None,
) -> Tuple[int, float, Optional[float]]:
    """Returns (weeks_late, penalty, final_score).

    The penalty is 0 when waived, the teacher's manual value when one is set, and otherwise the
    late-week rule (capped by max_penalty). final_score is None until a raw score exists.
    """
    late = weeks_late(milestone.due_week, submitted_week)
    if penalty_waived:
        penalty = 0.0
    elif manual_penalty is not None:
        penalty = float(manual_penalty)
    else:
        suggested = late * (milestone.penalty_per_week or 0.0)
        if milestone.max_penalty is not None:
            suggested = min(suggested, milestone.max_penalty)
        penalty = round(suggested, 2)
    final = None if raw_score is None else round(max(0.0, raw_score - penalty), 2)
    return late, penalty, final


def record_milestone_grade(
    db: Session,
    milestone: LabMilestoneDefinition,
    student_id: str,
    *,
    graded_by_teacher_id: Optional[str],
    status: str = "completed",
    raw_score: Optional[float] = None,
    submitted_week: Optional[int] = None,
    penalty_waived: bool = False,
    manual_penalty: Optional[float] = None,
    feedback: Optional[str] = None,
    class_session_id: Optional[str] = None,
) -> LabCheckpointGrade:
    """Creates or updates the (milestone, student) cell and recomputes its penalty and final score."""
    if status not in GRADE_STATUSES:
        raise ValueError(f"Unknown grade status '{status}'")

    grade = (
        db.query(LabCheckpointGrade)
        .filter(
            LabCheckpointGrade.milestone_id == milestone.id,
            LabCheckpointGrade.student_id == student_id,
        )
        .first()
    )
    if grade is None:
        grade = LabCheckpointGrade(
            id=str(uuid.uuid4()),
            milestone_id=milestone.id,
            student_id=student_id,
        )
        db.add(grade)

    late, penalty, final = calculate_final_grade(
        milestone, raw_score, submitted_week, penalty_waived, manual_penalty
    )
    grade.graded_by_teacher_id = graded_by_teacher_id
    grade.class_session_id = class_session_id
    grade.status = status
    grade.raw_score = raw_score
    grade.submitted_week = submitted_week
    grade.weeks_late = late
    grade.penalty_applied = penalty
    grade.penalty_waived = bool(penalty_waived)
    grade.manual_penalty = manual_penalty
    grade.penalty_source = penalty_source_for(penalty_waived, manual_penalty)
    grade.final_score = final
    grade.feedback = feedback
    grade.updated_at = datetime.now(timezone.utc)
    db.flush()
    return grade


def recalculate_milestone(db: Session, milestone: LabMilestoneDefinition) -> Tuple[int, int, int]:
    """After a due-week or penalty change: recomputes only "auto" rows.

    Returns (recalculated, skipped_manual, skipped_waived). Raw scores and submitted weeks never change.
    """
    recalculated = skipped_manual = skipped_waived = 0
    grades = db.query(LabCheckpointGrade).filter(LabCheckpointGrade.milestone_id == milestone.id).all()
    for grade in grades:
        if grade.penalty_source == "manual":
            skipped_manual += 1
            continue
        if grade.penalty_source == "waived":
            skipped_waived += 1
            continue
        late, penalty, final = calculate_final_grade(milestone, grade.raw_score, grade.submitted_week, False, None)
        grade.weeks_late = late
        grade.penalty_applied = penalty
        grade.final_score = final
        grade.updated_at = datetime.now(timezone.utc)
        recalculated += 1
    db.flush()
    return recalculated, skipped_manual, skipped_waived


def matrix_total(grades: List[LabCheckpointGrade]) -> float:
    """Sum of final scores for the given cells, rounded to 2 decimals. Cells without a final score count as 0."""
    return round(sum(g.final_score for g in grades if g.final_score is not None), 2)
