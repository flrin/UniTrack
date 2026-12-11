import os
import unittest
from datetime import datetime, timezone
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from database import Base, get_db
from main import app
from models import ClassSession, TravelTimeCache, User
from auth_support import bearer_value

CANTEMIR = (46.7729, 23.6213, "Univ Dimitrie Cantemir, etaj 5")
MATHEMATICA = (46.7766, 23.5938, "Cladirea Mathematica")
FSEGA = (46.7732, 23.6236, "Cladirea FSEGA")
DAY = "2026-11-10"  # a Tuesday; the campus day spans 22:00 UTC the day before


def _utc(hour, minute=0):
    return datetime(2026, 11, 10, hour, minute, tzinfo=timezone.utc)


def _session(session_id, subject, place, start, end, room="DC508"):
    lat, lng, building = place
    return ClassSession(
        id=session_id,
        subject=subject,
        start_time=start,
        end_time=end,
        building_name=building,
        target_lat=lat,
        target_lng=lng,
        radius_meters=100.0,
        required_group="933/1",
        is_optional=False,
        room=room,
        teacher_name="Conf. Test",
        frequency="",
        class_type="Curs",
    )


class TestCommuteApi(unittest.TestCase):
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
        self.year_patch = patch("main.ensure_year_code_loaded", return_value=None)
        self.year_patch.start()
        self.env_patch = patch.dict(os.environ, {"GOOGLE_MAPS_API_KEY": "", "COMMUTE_BUFFER_MINUTES": "5"})
        self.env_patch.start()

    def tearDown(self):
        self.env_patch.stop()
        self.year_patch.stop()
        app.dependency_overrides.clear()
        self.engine.dispose()

    def _seed(self, *sessions):
        db = self.SessionLocal()
        try:
            db.add(User(id="student-1", name="Alice", role="student", group="933/1", optionals=[]))
            db.add_all(sessions)
            db.commit()
        finally:
            db.close()

    def _get(self, params=None):
        query = {"date": DAY, **(params or {})}
        return self.client.get(
            "/api/student/commutes", params=query, headers={"Authorization": bearer_value("student-1")}
        )

    def test_cantemir_to_mathematica_uses_heuristic_bus(self):
        self._seed(
            _session("a", "Curs A", CANTEMIR, _utc(8), _utc(10)),
            _session("b", "Curs B", MATHEMATICA, _utc(10, 20), _utc(12, 20), room="M101"),
        )
        response = self._get()
        self.assertEqual(response.status_code, 200, response.text)
        legs = response.json()
        self.assertEqual(len(legs), 1)
        leg = legs[0]
        self.assertEqual((leg["from_class_id"], leg["to_class_id"]), ("a", "b"))
        self.assertEqual(leg["gap_minutes"], 20)
        self.assertTrue(2100 <= leg["distance_meters"] <= 2170)
        self.assertEqual(leg["recommended_mode"], "bus")
        self.assertEqual(leg["bus_minutes"], 16)
        self.assertEqual(leg["recommended_minutes"], 16)
        self.assertFalse(leg["tight_connection"])  # 16 min travel fits a 20 min gap
        self.assertEqual(leg["leave_by_time"], "2026-11-10T09:59:00Z")  # 10:20 - (16 + 5)
        self.assertEqual(leg["source"], "heuristic")
        self.assertAlmostEqual(leg["to_lat"], MATHEMATICA[0])

    def test_tight_connection_when_travel_exceeds_gap(self):
        self._seed(
            _session("a", "Curs A", CANTEMIR, _utc(8), _utc(10)),
            _session("b", "Curs B", MATHEMATICA, _utc(10, 10), _utc(12, 10), room="M101"),
        )
        leg = self._get().json()[0]
        self.assertEqual(leg["gap_minutes"], 10)
        self.assertTrue(leg["tight_connection"])

    def test_same_building_back_to_back_is_not_a_commute(self):
        self._seed(
            _session("a", "Curs A", CANTEMIR, _utc(8), _utc(10)),
            _session("b", "Lab B", CANTEMIR, _utc(10), _utc(12), room="DC510"),
        )
        self.assertEqual(self._get().json(), [])

    def test_gap_over_an_hour_is_not_a_commute(self):
        self._seed(
            _session("a", "Curs A", CANTEMIR, _utc(8), _utc(10)),
            _session("b", "Curs B", MATHEMATICA, _utc(12, 30), _utc(14, 30), room="M101"),
        )
        self.assertEqual(self._get().json(), [])

    def test_cantemir_to_fsega_is_a_short_walk(self):
        # ~180 m apart, above the 80 m same-building radius.
        self._seed(
            _session("a", "Curs A", CANTEMIR, _utc(8), _utc(10)),
            _session("b", "Curs B", FSEGA, _utc(10, 5), _utc(12, 5)),
        )
        leg = self._get().json()[0]
        self.assertTrue(150 <= leg["distance_meters"] <= 200)
        self.assertEqual(leg["recommended_mode"], "walk")
        self.assertEqual(leg["walking_minutes"], 3)
        self.assertFalse(leg["tight_connection"])

    def test_virtual_sessions_are_ignored(self):
        self._seed(
            _session("a", "Curs A", CANTEMIR, _utc(8), _utc(10)),
            _session("v", "Seminar online", (0.0, 0.0, "Virtual"), _utc(10, 5), _utc(10, 40), room="Teams"),
            _session("b", "Curs B", MATHEMATICA, _utc(10, 50), _utc(12), room="M101"),
        )
        legs = self._get().json()
        self.assertEqual(len(legs), 1)
        self.assertEqual((legs[0]["from_class_id"], legs[0]["to_class_id"]), ("a", "b"))
        self.assertEqual(legs[0]["gap_minutes"], 50)

    def test_buffer_query_shifts_leave_by(self):
        self._seed(
            _session("a", "Curs A", CANTEMIR, _utc(8), _utc(10)),
            _session("b", "Curs B", MATHEMATICA, _utc(10, 20), _utc(12, 20), room="M101"),
        )
        leg = self._get({"buffer_minutes": 10}).json()[0]
        self.assertEqual(leg["buffer_minutes"], 10)
        self.assertEqual(leg["leave_by_time"], "2026-11-10T09:54:00Z")  # 10:20 - (16 + 10)

    def test_other_day_has_no_commutes(self):
        self._seed(
            _session("a", "Curs A", CANTEMIR, _utc(8), _utc(10)),
            _session("b", "Curs B", MATHEMATICA, _utc(10, 20), _utc(12, 20), room="M101"),
        )
        self.assertEqual(self._get({"date": "2026-11-11"}).json(), [])

    def test_requires_authorization(self):
        response = self.client.get("/api/student/commutes", params={"date": DAY})
        self.assertEqual(response.status_code, 401)

    def _google_fetch(self, origin, destination, mode, api_key):
        return (2100, 1500) if mode == "walking" else (2000, 900)

    def test_google_distance_matrix_is_cached_per_pair(self):
        self._seed(
            _session("a", "Curs A", CANTEMIR, _utc(8), _utc(10)),
            _session("b", "Curs B", MATHEMATICA, _utc(10, 20), _utc(12, 20), room="M101"),
        )
        with patch.dict(os.environ, {"GOOGLE_MAPS_API_KEY": "test-key"}), patch(
            "commute._fetch_distance_matrix", side_effect=self._google_fetch
        ) as fetch:
            first = self._get().json()[0]
            self.assertEqual(first["source"], "google_distance_matrix")
            self.assertEqual(first["walking_minutes"], 25)  # 1500 s
            self.assertEqual(first["bus_minutes"], 15)  # 900 s
            self.assertEqual(fetch.call_count, 2)  # walking + transit

            second = self._get().json()[0]
            self.assertEqual(second["source"], "google_distance_matrix")
            self.assertEqual(fetch.call_count, 2)  # served from TravelTimeCache

        db = self.SessionLocal()
        try:
            self.assertEqual(db.query(TravelTimeCache).count(), 1)
        finally:
            db.close()

    def test_google_failure_falls_back_to_heuristic_without_caching(self):
        self._seed(
            _session("a", "Curs A", CANTEMIR, _utc(8), _utc(10)),
            _session("b", "Curs B", MATHEMATICA, _utc(10, 20), _utc(12, 20), room="M101"),
        )
        with patch.dict(os.environ, {"GOOGLE_MAPS_API_KEY": "test-key"}), patch(
            "commute._fetch_distance_matrix", side_effect=httpx.ConnectError("boom")
        ):
            leg = self._get().json()[0]
        self.assertEqual(leg["source"], "heuristic")
        self.assertEqual(leg["bus_minutes"], 16)

        db = self.SessionLocal()
        try:
            self.assertEqual(db.query(TravelTimeCache).count(), 0)
        finally:
            db.close()


if __name__ == "__main__":
    unittest.main()
