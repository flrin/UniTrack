import unittest
from datetime import date
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from database import Base, get_db
from main import app
from models import Classroom, RoomOccupancySlot, User
from room_availability import BusySlot, compute_availability, merge_busy_intervals
from scraper import (
    RoomTimetableLayoutError,
    get_second_semester_monday,
    get_teaching_week_for_date,
    is_excluded_room,
    parse_hours_range,
    parse_room_timetable_html,
    scrape_room_timetable,
    sync_classrooms_and_occupancy,
)
from utils import build_room_timetable_url, classify_building_group
from auth_support import bearer_value

ROOM_PAGE_HTML = """
<html><body>
<table>
  <tr><th>Ziua</th><th>Orele</th><th>Frecventa</th><th>Anul/Formatia</th><th>Tipul</th>
      <th>Disciplina</th><th>Cadrul didactic</th></tr>
  <tr><td>Luni</td><td>10-12</td><td></td><td>933/1</td><td>Laborator</td>
      <td>Interactiunea om-calculator</td><td>Conf. COJOCAR Grigoreta</td></tr>
  <tr><td>Marți</td><td>8,00-10,00</td><td>sapt. 2</td><td>I2</td><td>Curs</td>
      <td>Baze de date</td><td>Prof. Exemplu</td></tr>
  <tr><td>Vineri</td><td>nu se stie</td><td></td><td></td><td></td><td></td><td></td></tr>
</table>
</body></html>
"""


def _engine():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    return engine


class TestAvailabilityLogic(unittest.TestCase):
    def test_free_until_next_block(self):
        busy = [BusySlot("C310", 720, 780, "Algoritmi")]
        result = compute_availability(busy, now_minute=600)
        self.assertEqual(result.status, "free_now")
        self.assertEqual(result.status_label, "Free until 12:00 (120 min)")
        self.assertEqual(result.free_until_minute, 720)
        self.assertEqual(result.free_for_minutes, 120)
        self.assertEqual(result.next_class_subject, "Algoritmi")

    def test_rest_of_day_when_nothing_follows(self):
        result = compute_availability([], now_minute=600)
        self.assertEqual(result.status_label, "Free for rest of day")
        self.assertIsNone(result.free_for_minutes)
        self.assertEqual(result.window_minutes, 9999)

    def test_occupied_beyond_threshold_is_not_free(self):
        busy = [BusySlot("DC508", 600, 720, "Baze de date")]
        self.assertIsNone(compute_availability(busy, now_minute=610))

    def test_free_soon_within_threshold(self):
        busy = [BusySlot("SOON", 540, 610, "Cloud")]
        result = compute_availability(busy, now_minute=600)
        self.assertEqual(result.status, "free_soon")
        self.assertEqual(result.status_label, "Free at 10:10 (in 10 min)")
        self.assertEqual(result.free_in_minutes, 10)
        self.assertIsNone(result.free_for_minutes)

    def test_free_soon_with_following_block(self):
        busy = [BusySlot("SOON", 540, 610, "Cloud"), BusySlot("SOON", 620, 700, "Retele")]
        result = compute_availability(busy, now_minute=600)
        self.assertEqual(result.status_label, "Free at 10:10 (in 10 min) · until 10:20")
        self.assertEqual(result.free_for_minutes, 10)
        self.assertEqual(result.next_class_subject, "Retele")

    def test_back_to_back_slots_merge_into_one_block(self):
        busy = [BusySlot("R", 600, 660, "A"), BusySlot("R", 660, 720, "B")]
        self.assertEqual(merge_busy_intervals(busy), [(600, 720, "A")])
        self.assertIsNone(compute_availability(busy, now_minute=610))

    def test_slot_ending_exactly_now_is_free(self):
        busy = [BusySlot("R", 540, 600, "A")]
        self.assertEqual(compute_availability(busy, now_minute=600).status_label, "Free for rest of day")


class TestParsing(unittest.TestCase):
    def test_hours_range_formats(self):
        self.assertEqual(parse_hours_range("8-10"), (480, 600))
        self.assertEqual(parse_hours_range("10:00-12:00"), (600, 720))
        self.assertEqual(parse_hours_range("8,00-10,00"), (480, 600))
        self.assertIsNone(parse_hours_range("nu se stie"))
        self.assertIsNone(parse_hours_range("12-10"))

    def test_room_page_entries(self):
        entries = parse_room_timetable_html(ROOM_PAGE_HTML)
        self.assertEqual(len(entries), 2)
        self.assertEqual(entries[0]["day_of_week"], 0)
        self.assertEqual((entries[0]["start_minute"], entries[0]["end_minute"]), (600, 720))
        self.assertEqual(entries[0]["subject"], "Interactiunea om-calculator")
        self.assertEqual(entries[0]["frequency"], "")
        self.assertEqual(entries[1]["day_of_week"], 1)
        self.assertEqual(entries[1]["frequency"], "sapt. 2")
        self.assertEqual(entries[1]["formatia"], "I2")

    def test_columns_located_by_header_name(self):
        html = """
        <table>
          <tr><th>Disciplina</th><th>Orele</th><th>Ziua</th></tr>
          <tr><td>Cloud</td><td>14-16</td><td>Joi</td></tr>
        </table>"""
        entries = parse_room_timetable_html(html)
        self.assertEqual(len(entries), 1)
        self.assertEqual(entries[0]["day_of_week"], 3)
        self.assertEqual(entries[0]["subject"], "Cloud")

    def test_unrecognised_layout_raises(self):
        with self.assertRaises(RoomTimetableLayoutError):
            parse_room_timetable_html("<table><tr><th>Foo</th></tr></table>")


class TestRoomUrlsAndClassification(unittest.TestCase):
    def test_slash_codes_have_two_filename_styles(self):
        pct = build_room_timetable_url("2/I", style="percent", academic_year=2026, semester=1)
        under = build_room_timetable_url("2/I", style="underscore", academic_year=2026, semester=1)
        self.assertTrue(pct.endswith("/sali/2%2FI.html"))
        self.assertTrue(under.endswith("/sali/2_I.html"))

    def test_building_groups(self):
        self.assertEqual(classify_building_group("Univ Dimitrie Cantemir, etaj 5"), "Dimitrie Cantemir")
        self.assertEqual(classify_building_group("Cladirea FSEGA, etaj 3"), "FSEGA")
        self.assertEqual(classify_building_group("Cladirea Centrala UBB"), "Cladirea Centrala")
        self.assertEqual(classify_building_group("Virtual"), "Other")

    def test_excluded_rooms(self):
        self.assertFalse(is_excluded_room("DC508", "Univ Dimitrie Cantemir, etaj 5"))
        self.assertTrue(is_excluded_room("X1", "Virtual"))
        self.assertTrue(is_excluded_room("Catedra IA", ""))


class TestTeachingWeeks(unittest.TestCase):
    def test_first_semester_weeks(self):
        self.assertEqual(get_teaching_week_for_date(date(2026, 10, 1), 2026), 1)
        self.assertEqual(get_teaching_week_for_date(date(2026, 11, 9), 2026), 7)
        self.assertEqual(get_teaching_week_for_date(date(2027, 1, 1), 2026), 14)
        self.assertIsNone(get_teaching_week_for_date(date(2027, 1, 8), 2026))

    def test_summer_is_outside_semesters(self):
        self.assertIsNone(get_teaching_week_for_date(date(2026, 7, 15), 2026))

    def test_second_semester_uses_its_own_start(self):
        self.assertEqual(get_second_semester_monday(2026), date(2027, 2, 1))
        self.assertEqual(get_teaching_week_for_date(date(2027, 2, 1), 2026), 1)
        self.assertEqual(get_teaching_week_for_date(date(2027, 2, 15), 2026), 3)
        self.assertIsNone(get_teaching_week_for_date(date(2027, 6, 1), 2026))


ROOMS = {
    "DC508": {"building_name": "Univ Dimitrie Cantemir, etaj 5", "target_lat": 46.7729, "target_lng": 23.6213},
    "GONE": {"building_name": "Cladirea FSEGA", "target_lat": 46.7732, "target_lng": 23.6236},
    "V1": {"building_name": "Virtual", "target_lat": 46.7, "target_lng": 23.6},
}


class TestRoomSync(unittest.TestCase):
    def setUp(self):
        self.engine = _engine()
        self.SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=self.engine)
        self.db = self.SessionLocal()

    def tearDown(self):
        self.db.close()

    def _pages(self, url):
        # DC508 has a page; GONE has neither filename variant (404 on both).
        return ROOM_PAGE_HTML if "DC508" in url else None

    def test_sync_writes_slots_and_skips_missing_pages(self):
        with patch("scraper._get_room_html", side_effect=self._pages):
            result = sync_classrooms_and_occupancy(
                self.db, rooms=ROOMS, academic_year=2026, semester=1
            )
        self.db.commit()

        self.assertEqual(result["rooms_synced"], 3)
        self.assertEqual(result["rooms_skipped"], ["GONE"])
        self.assertEqual(result["slots_written"], 2)
        self.assertTrue(self.db.get(Classroom, "V1").is_excluded)
        self.assertEqual(self.db.get(Classroom, "DC508").building_group, "Dimitrie Cantemir")

    def test_resync_replaces_instead_of_duplicating(self):
        with patch("scraper._get_room_html", side_effect=self._pages):
            sync_classrooms_and_occupancy(self.db, rooms=ROOMS, academic_year=2026, semester=1)
            self.db.commit()
            sync_classrooms_and_occupancy(self.db, rooms=ROOMS, academic_year=2026, semester=1)
            self.db.commit()
        self.assertEqual(self.db.query(RoomOccupancySlot).count(), 2)

    def test_second_semester_does_not_collide(self):
        with patch("scraper._get_room_html", side_effect=self._pages):
            sync_classrooms_and_occupancy(self.db, rooms=ROOMS, academic_year=2026, semester=1)
            sync_classrooms_and_occupancy(self.db, rooms=ROOMS, academic_year=2026, semester=2)
            self.db.commit()
        self.assertEqual(self.db.query(RoomOccupancySlot).count(), 4)

    def test_layout_error_keeps_existing_slots(self):
        with patch("scraper._get_room_html", side_effect=self._pages):
            sync_classrooms_and_occupancy(self.db, rooms=ROOMS, academic_year=2026, semester=1)
            self.db.commit()

        broken = "<table><tr><th>Foo</th></tr></table>"
        with patch("scraper._get_room_html", return_value=broken):
            result = sync_classrooms_and_occupancy(
                self.db, rooms=ROOMS, academic_year=2026, semester=1
            )
            self.db.commit()
        self.assertIn("DC508", result["rooms_skipped"])
        self.assertEqual(self.db.query(RoomOccupancySlot).count(), 2)

    def test_scraper_gate_disables_page_fetches(self):
        with patch.dict("os.environ", {"SCRAPE_ALL_ROOM_TIMETABLES": "0"}), patch(
            "scraper._get_room_html"
        ) as fetch:
            result = sync_classrooms_and_occupancy(
                self.db, rooms=ROOMS, academic_year=2026, semester=1
            )
        fetch.assert_not_called()
        self.assertEqual(result["slots_written"], 0)

    def test_404_on_both_variants_returns_none(self):
        with patch("scraper._get_room_html", return_value=None):
            self.assertIsNone(scrape_room_timetable("2/I", academic_year=2026, semester=1))

    def test_transport_error_is_reported_as_skipped(self):
        def flaky(url):
            raise httpx.ConnectError("boom")

        with patch("scraper._get_room_html", side_effect=flaky):
            result = sync_classrooms_and_occupancy(
                self.db, rooms=ROOMS, academic_year=2026, semester=1
            )
        self.assertEqual(sorted(result["rooms_skipped"]), ["DC508", "GONE"])


class TestFreeRoomsApi(unittest.TestCase):
    # Monday 9 Nov 2026, 10:00 Bucharest (08:00 UTC) is teaching week 7 (odd).
    AT = "2026-11-09T08:00:00Z"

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

        db = self.SessionLocal()
        try:
            db.add_all(
                [
                    User(id="teacher-1", name="Grigoreta Cojocar", role="teacher", group="", optionals=[]),
                    User(id="student-1", name="Alice Doe", role="student", group="933/1", optionals=[]),
                    Classroom(room_code="DC508", building_name="Univ Dimitrie Cantemir, etaj 5",
                              building_group="Dimitrie Cantemir", target_lat=46.7729, target_lng=23.6213),
                    Classroom(room_code="D101", building_name="Univ Dimitrie Cantemir, etaj 1",
                              building_group="Dimitrie Cantemir", target_lat=46.7729, target_lng=23.6213),
                    Classroom(room_code="C310", building_name="Cladirea FSEGA",
                              building_group="FSEGA", target_lat=46.7732, target_lng=23.6236),
                    Classroom(room_code="SOONROOM", building_name="Cladirea FSEGA",
                              building_group="FSEGA", target_lat=46.7732, target_lng=23.6236),
                    Classroom(room_code="V1", building_name="Virtual", building_group="Other",
                              target_lat=46.7, target_lng=23.6, is_excluded=True),
                ]
            )
            db.add_all(
                [
                    # Monday 10:00-12:00 busy in DC508 every week.
                    RoomOccupancySlot(id="s1", room_code="DC508", academic_year=2026, semester=1,
                                      day_of_week=0, start_minute=600, end_minute=720,
                                      frequency="", subject="Baze de date"),
                    # Monday 12:00-13:00 busy in C310 on odd weeks only.
                    RoomOccupancySlot(id="s2", room_code="C310", academic_year=2026, semester=1,
                                      day_of_week=0, start_minute=720, end_minute=780,
                                      frequency="sapt. 1", subject="Algoritmi"),
                    # Even-week-only slot: must not affect week 7.
                    RoomOccupancySlot(id="s3", room_code="C310", academic_year=2026, semester=1,
                                      day_of_week=0, start_minute=540, end_minute=600,
                                      frequency="sapt. 2", subject="Retele"),
                    # Ends in 10 minutes from 10:00.
                    RoomOccupancySlot(id="s4", room_code="SOONROOM", academic_year=2026, semester=1,
                                      day_of_week=0, start_minute=540, end_minute=610,
                                      frequency="", subject="Cloud"),
                ]
            )
            db.commit()
        finally:
            db.close()

        self.year_patch = patch("main.ensure_year_code_loaded", return_value=None)
        self.year_patch.start()

    def tearDown(self):
        self.year_patch.stop()
        app.dependency_overrides.clear()

    def _get(self, params, token="student-1"):
        return self.client.get(
            "/api/rooms/free", params={"at": self.AT, **params}, headers={"Authorization": bearer_value(token)}
        )

    def test_free_rooms_for_now(self):
        response = self._get({})
        self.assertEqual(response.status_code, 200, response.text)
        rooms = {item["room_code"]: item for item in response.json()}
        self.assertNotIn("DC508", rooms)  # busy 10:00-12:00
        self.assertNotIn("SOONROOM", rooms)  # free_soon is hidden by default
        self.assertNotIn("V1", rooms)  # excluded
        self.assertEqual(rooms["C310"]["status_label"], "Free until 12:00 (120 min)")
        self.assertEqual(rooms["C310"]["free_until_time"], "12:00")
        self.assertEqual(rooms["C310"]["next_class_subject"], "Algoritmi")

    def test_even_week_slot_is_ignored_in_odd_week(self):
        rooms = {item["room_code"] for item in self._get({}).json()}
        self.assertIn("C310", rooms)

    def test_include_soon_adds_amber_rooms_first_free_now(self):
        items = self._get({"include_soon": "true"}).json()
        codes = [item["room_code"] for item in items]
        self.assertEqual(codes[-1], "SOONROOM")
        soon = next(item for item in items if item["room_code"] == "SOONROOM")
        self.assertEqual(soon["status"], "free_soon")
        self.assertEqual(soon["status_label"], "Free at 10:10 (in 10 min)")
        self.assertEqual(soon["free_in_minutes"], 10)

    def test_building_filter(self):
        items = self._get({"building": "Dimitrie Cantemir"}).json()
        self.assertEqual({item["room_code"] for item in items}, {"D101"})

    def test_distance_sort_and_distance_field(self):
        items = self._get({"lat": 46.7729, "lng": 23.6213, "sort_by": "distance"}).json()
        self.assertEqual([item["room_code"] for item in items], ["D101", "C310"])
        self.assertEqual(items[0]["distance_meters"], 0.0)
        self.assertGreater(items[1]["distance_meters"], 100)

    def test_outside_semester_returns_empty_list(self):
        response = self.client.get(
            "/api/rooms/free",
            params={"at": "2026-07-15T07:00:00Z"},
            headers={"Authorization": bearer_value("student-1")},
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), [])

    def test_invalid_at_is_rejected(self):
        response = self._get({"at": "not-a-time"})
        self.assertEqual(response.status_code, 400)

    def test_invalid_sort_is_rejected(self):
        response = self._get({"sort_by": "random"})
        self.assertEqual(response.status_code, 422)

    def test_requires_authorization(self):
        response = self.client.get("/api/rooms/free", params={"at": self.AT})
        self.assertEqual(response.status_code, 401)

    def test_all_rooms_omits_excluded(self):
        response = self.client.get("/api/rooms/all", headers={"Authorization": bearer_value("student-1")})
        self.assertEqual(response.status_code, 200)
        codes = [item["room_code"] for item in response.json()]
        self.assertNotIn("V1", codes)
        self.assertIn("DC508", codes)

    def test_sync_is_teacher_only(self):
        response = self.client.post("/api/rooms/sync", headers={"Authorization": bearer_value("student-1")})
        self.assertEqual(response.status_code, 403)


if __name__ == "__main__":
    unittest.main()
