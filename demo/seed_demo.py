"""Builds the demo database: synthetic users, classes timed around "now", rooms, news, office hours.

Run from the repo root:  backend\\venv\\Scripts\\python.exe demo\\seed_demo.py
It writes demo/demo.db and deletes the old file first. Nothing here touches backend/unitrack.db.
"""

import os
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

DEMO_DIR = Path(__file__).resolve().parent
BACKEND_DIR = DEMO_DIR.parent / "backend"
DEMO_DB = DEMO_DIR / "demo.db"

os.environ["DATABASE_URL"] = f"sqlite:///{DEMO_DB.as_posix()}"
sys.path.insert(0, str(BACKEND_DIR))

from database import Base, SessionLocal, engine  # noqa: E402
from models import (  # noqa: E402
    Classroom,
    ClassSession,
    FacultyAnnouncement,
    OfficeHourRule,
    TeamsChannel,
    User,
)

# Campus coordinates from backend/scraper.py (Cladirea Centrala UBB).
CAMPUS_LAT, CAMPUS_LNG = 46.7679, 23.5898

ALICE_ID = "demo-student-alice"
BOB_ID = "demo-student-bob"
ANA_ID = "demo-teacher-ana"

NOW = datetime.now(timezone.utc).replace(microsecond=0)


def at(minutes: int) -> datetime:
    return NOW + timedelta(minutes=minutes)


def session(
    session_id: str,
    subject: str,
    start: int,
    end: int,
    group: str,
    room: str,
    class_type: str,
    optional: bool = False,
) -> ClassSession:
    return ClassSession(
        id=session_id,
        subject=subject,
        start_time=at(start),
        end_time=at(end),
        building_name="Cladirea Centrala UBB",
        target_lat=CAMPUS_LAT,
        target_lng=CAMPUS_LNG,
        radius_meters=150.0,
        required_group=group,
        is_optional=optional,
        room=room,
        teacher_name="Ana Example",
        frequency="",
        class_type=class_type,
    )


def main() -> None:
    if DEMO_DB.exists():
        DEMO_DB.unlink()
    Base.metadata.create_all(bind=engine)
    db = SessionLocal()
    try:
        db.add_all(
            [
                User(
                    id=ALICE_ID,
                    name="Alice Doe",
                    role="student",
                    group="933/1",
                    optionals=["Cloud Computing"],
                ),
                User(id=BOB_ID, name="Bob Doe", role="student", group="933/1", optionals=[]),
                User(id=ANA_ID, name="Ana Example", role="teacher", group="", optionals=[]),
            ]
        )
        db.add_all(
            [
                # Running now: the lab the demo checks into and queues for.
                session("demo-lab", "Baze de date", -10, 80, "933/1", "DC508", "Laborator"),
                # Later today, for the schedule and commute scenes.
                session("demo-lecture", "Algoritmi", 150, 230, "933", "C310", "Curs"),
                session("demo-seminar", "Programare web", 240, 320, "933/1", "DC508", "Seminar"),
                # Elective, so Alice can see optional courses.
                session(
                    "demo-elective",
                    "Cloud Computing",
                    300,
                    380,
                    "933/1",
                    "C310",
                    "Curs",
                    optional=True,
                ),
            ]
        )
        db.add_all(
            [
                Classroom(
                    room_code="DC508",
                    building_name="Cladirea Centrala UBB",
                    building_group="Cladirea Centrala",
                    target_lat=CAMPUS_LAT,
                    target_lng=CAMPUS_LNG,
                ),
                Classroom(
                    room_code="C310",
                    building_name="Cladirea Centrala UBB",
                    building_group="Cladirea Centrala",
                    target_lat=CAMPUS_LAT + 0.0002,
                    target_lng=CAMPUS_LNG + 0.0002,
                ),
                Classroom(
                    room_code="MAT22",
                    building_name="Cladirea Mathematica",
                    building_group="Mathematica",
                    target_lat=46.7766,
                    target_lng=23.5938,
                ),
            ]
        )
        db.add_all(
            [
                FacultyAnnouncement(
                    id="demo-news-1",
                    title="Sesiunea de examene de iarna",
                    summary="Calendarul examenelor pentru semestrul I este publicat.",
                    url="https://www.cs.ubbcluj.ro/",
                    language="ro",
                    source_section="main_ro",
                    category="general",
                    published_at=at(-1440),
                    scraped_at=NOW,
                ),
                FacultyAnnouncement(
                    id="demo-news-2",
                    title="Laboratoare de programare web: grupe noi",
                    summary="Au fost deschise locuri suplimentare la laboratoarele de vineri.",
                    url="https://www.cs.ubbcluj.ro/",
                    language="ro",
                    source_section="students_ro",
                    category="students",
                    published_at=at(-300),
                    scraped_at=NOW,
                ),
            ]
        )
        db.add(
            OfficeHourRule(
                teacher_id=ANA_ID,
                day_of_week=(NOW.weekday() + 1) % 7,
                start_time_local="10:00",
                end_time_local="12:00",
                slot_minutes=15,
                location_type="in_person",
                room="DC508",
                building_name="Cladirea Centrala UBB",
                notes="Consultatii pentru laborator",
                is_active=True,
            )
        )
        db.add(
            TeamsChannel(
                teacher_id=ANA_ID,
                subject="Baze de date",
                class_type="",
                required_group="933/1",
                team_code="demo-team-code",
                note="Canalul grupei 933/1",
            )
        )
        db.commit()
        print(f"Seeded {DEMO_DB} at {NOW.isoformat()}")
        print("Users:", ALICE_ID, BOB_ID, ANA_ID)
    finally:
        db.close()


if __name__ == "__main__":
    main()
