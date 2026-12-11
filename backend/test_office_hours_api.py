import unittest
from collections import Counter
from datetime import date, datetime, time, timedelta, timezone
from unittest.mock import patch
from zoneinfo import ZoneInfo

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from database import Base, get_db
from main import app
from models import Classroom, OfficeHourBooking, User
from office_hours import (
    build_booking_ics,
    clean_agenda,
    slot_starts_for_day,
    validate_window,
)

from auth_support import bearer_value

TZ = ZoneInfo("Europe/Bucharest")
THURSDAY = 3

TEACHER = {"Authorization": bearer_value("teacher-1")}  # Grigoreta Cojocar
OTHER_TEACHER = {"Authorization": bearer_value("teacher-2")}  # Ion Popescu
STUDENT = {"Authorization": bearer_value("student-1")}  # not in the teacher's classes: the thesis advising case
OTHER_STUDENT = {"Authorization": bearer_value("student-2")}
THIRD_STUDENT = {"Authorization": bearer_value("student-3")}

AGENDA = "Thesis chapter 2 feedback"
TEAMS_URL = "https://teams.microsoft.com/l/meetup-join/office-hours-demo"


def _block(**overrides):
    body = {
        "day_of_week": THURSDAY,
        "start_time_local": "14:00",
        "end_time_local": "15:00",
        "location_type": "in_person",
        "room": "DC508",
        "notes": "Thesis advising and OS/OOP questions",
    }
    body.update(overrides)
    return body


class OfficeHoursApiBase(unittest.TestCase):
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

        db = self.SessionLocal()
        try:
            db.add_all(
                [
                    User(id="teacher-1", name="Grigoreta Cojocar", role="teacher", group="", optionals=[]),
                    User(id="teacher-2", name="Ion Popescu", role="teacher", group="", optionals=[]),
                    User(id="student-1", name="Alice Doe", role="student", group="933/1", optionals=[]),
                    User(id="student-2", name="Bob Roe", role="student", group="933/2", optionals=[]),
                    User(id="student-3", name="Carol Vale", role="student", group="934/1", optionals=[]),
                    Classroom(
                        room_code="DC508",
                        building_name="Univ Dimitrie Cantemir",
                        building_group="DC",
                        target_lat=46.7729,
                        target_lng=23.6213,
                        is_excluded=False,
                    ),
                    Classroom(
                        room_code="OLD1",
                        building_name="Old building",
                        building_group="OLD",
                        target_lat=46.77,
                        target_lng=23.62,
                        is_excluded=True,
                    ),
                ]
            )
            db.commit()
        finally:
            db.close()

    def tearDown(self):
        app.dependency_overrides.clear()
        self.engine.dispose()

    def _publish_rule(self, headers=TEACHER, **overrides):
        return self.client.post("/api/teacher/office-hours/rules", json=_block(**overrides), headers=headers)

    def _slots(self, headers=STUDENT, teacher_id="teacher-1", days=14):
        response = self.client.get(
            f"/api/office-hours/teachers/{teacher_id}/slots", params={"days": days}, headers=headers
        )
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def _first_open_slot(self, headers=STUDENT, teacher_id="teacher-1"):
        open_slots = [slot for slot in self._slots(headers, teacher_id) if not slot["is_booked"]]
        self.assertTrue(open_slots, "expected at least one open slot")
        return open_slots[0]

    def _book(self, slot, headers=STUDENT, agenda=AGENDA):
        return self.client.post(
            "/api/office-hours/bookings",
            json={"rule_id": slot["rule_id"], "slot_start": slot["slot_start"], "agenda_note": agenda},
            headers=headers,
        )


class OfficeHourRulesTests(OfficeHoursApiBase):
    def test_a_teacher_publishes_a_block_with_its_room_and_building(self):
        response = self._publish_rule()
        self.assertEqual(response.status_code, 201, response.text)
        body = response.json()
        self.assertEqual(body["room"], "DC508")
        self.assertEqual(body["building_name"], "Univ Dimitrie Cantemir")
        self.assertEqual((body["start_time_local"], body["end_time_local"]), ("14:00", "15:00"))
        self.assertTrue(body["is_active"])

    def test_unknown_or_excluded_rooms_and_bad_windows_are_rejected(self):
        self.assertEqual(self._publish_rule(room="NOPE1").status_code, 422)
        self.assertEqual(self._publish_rule(room="OLD1").status_code, 422)
        self.assertEqual(self._publish_rule(end_time_local="14:10").status_code, 422)
        self.assertEqual(self._publish_rule(start_time_local="25:00").status_code, 422)
        self.assertEqual(self._publish_rule(day_of_week=7).status_code, 422)

    def test_an_online_block_needs_a_meeting_link(self):
        no_link = self._publish_rule(location_type="online", room=None)
        self.assertEqual(no_link.status_code, 422)
        ok = self._publish_rule(location_type="online", room=None, meeting_url=TEAMS_URL)
        self.assertEqual(ok.status_code, 201, ok.text)
        self.assertEqual(ok.json()["meeting_url"], TEAMS_URL)

    def test_students_cannot_publish_blocks(self):
        response = self._publish_rule(headers=STUDENT)
        self.assertIn(response.status_code, (401, 403))

    def test_pausing_a_block_removes_it_from_the_directory(self):
        rule_id = self._publish_rule().json()["id"]
        directory = self.client.get("/api/office-hours/teachers", headers=STUDENT).json()
        self.assertEqual([teacher["teacher_id"] for teacher in directory], ["teacher-1"])

        self.assertEqual(
            self.client.delete(f"/api/teacher/office-hours/rules/{rule_id}", headers=OTHER_TEACHER).status_code,
            403,
        )
        self.assertEqual(
            self.client.delete(f"/api/teacher/office-hours/rules/{rule_id}", headers=TEACHER).status_code,
            200,
        )
        self.assertEqual(self.client.get("/api/office-hours/teachers", headers=STUDENT).json(), [])
        self.assertEqual(self._slots(), [])


class OfficeHourSlotTests(OfficeHoursApiBase):
    def test_slots_are_fifteen_minutes_apart_inside_the_block(self):
        self._publish_rule()
        slots = self._slots()
        self.assertTrue(slots)
        counts = Counter()
        for slot in slots:
            start = datetime.fromisoformat(slot["slot_start"].replace("Z", "+00:00")).astimezone(TZ)
            self.assertEqual(start.weekday(), THURSDAY)
            self.assertEqual(start.hour, 14)
            self.assertIn(start.minute, (0, 15, 30, 45))
            counts[start.date()] += 1
        self.assertTrue(all(count <= 4 for count in counts.values()))
        self.assertIn(4, counts.values())

    def test_the_slot_list_shows_that_a_slot_is_taken_but_not_by_whom(self):
        self._publish_rule()
        slot = self._first_open_slot()
        self.assertEqual(self._book(slot).status_code, 201)

        as_other = next(item for item in self._slots(OTHER_STUDENT) if item["slot_start"] == slot["slot_start"])
        self.assertTrue(as_other["is_booked"])
        self.assertFalse(as_other["booked_by_me"])

        as_booker = next(item for item in self._slots(STUDENT) if item["slot_start"] == slot["slot_start"])
        self.assertTrue(as_booker["booked_by_me"])

    def test_any_student_can_book_and_a_second_student_gets_a_conflict(self):
        self._publish_rule()
        slot = self._first_open_slot()
        booked = self._book(slot, headers=STUDENT)
        self.assertEqual(booked.status_code, 201, booked.text)
        self.assertEqual(booked.json()["teacher_name"], "Grigoreta Cojocar")
        self.assertEqual(booked.json()["location_detail"], "DC508 (Univ Dimitrie Cantemir)")

        taken = self._book(slot, headers=OTHER_STUDENT)
        self.assertEqual(taken.status_code, 409)
        self.assertEqual(taken.json()["detail"], "Slot already booked")

    def test_a_student_cannot_hold_two_consultations_at_the_same_time(self):
        self._publish_rule()
        self._publish_rule(headers=OTHER_TEACHER)
        slot = self._first_open_slot(teacher_id="teacher-1")
        self.assertEqual(self._book(slot).status_code, 201)

        other_teacher_slot = self._first_open_slot(teacher_id="teacher-2")
        clash = self._book(other_teacher_slot, headers=STUDENT)
        self.assertEqual(clash.status_code, 409)
        self.assertEqual(clash.json()["detail"], "You already have a consultation at this time")

    def test_a_misaligned_slot_a_short_agenda_or_a_past_slot_is_rejected(self):
        self._publish_rule()
        slot = self._first_open_slot()
        start = datetime.fromisoformat(slot["slot_start"].replace("Z", "+00:00"))

        misaligned = {"rule_id": slot["rule_id"], "slot_start": (start + timedelta(minutes=7)).isoformat(), "agenda_note": AGENDA}
        self.assertEqual(self.client.post("/api/office-hours/bookings", json=misaligned, headers=STUDENT).status_code, 422)

        self.assertEqual(self._book(slot, agenda="   ").status_code, 422)
        self.assertEqual(self._book(slot, agenda="ok").status_code, 422)
        missing = {"rule_id": slot["rule_id"], "slot_start": slot["slot_start"]}
        self.assertEqual(self.client.post("/api/office-hours/bookings", json=missing, headers=STUDENT).status_code, 422)

        last_week = (start - timedelta(days=7)).isoformat()
        past = {"rule_id": slot["rule_id"], "slot_start": last_week, "agenda_note": AGENDA}
        self.assertEqual(self.client.post("/api/office-hours/bookings", json=past, headers=STUDENT).status_code, 422)


class OfficeHourInviteTests(OfficeHoursApiBase):
    def _booking(self):
        self._publish_rule()
        response = self._book(self._first_open_slot())
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()

    def test_the_invite_is_a_single_calendar_event_for_both_participants(self):
        booking = self._booking()
        response = self.client.get(f"/api/office-hours/bookings/{booking['id']}/invite.ics", headers=STUDENT)
        self.assertEqual(response.status_code, 200)
        self.assertIn("text/calendar", response.headers["content-type"])
        body = response.text
        start = datetime.fromisoformat(booking["slot_start"].replace("Z", "+00:00"))
        self.assertIn("BEGIN:VCALENDAR", body)
        self.assertIn("METHOD:REQUEST", body)
        self.assertIn(f"DTSTART:{start.strftime('%Y%m%dT%H%M%SZ')}", body)
        self.assertIn(f"DTEND:{(start + timedelta(minutes=15)).strftime('%Y%m%dT%H%M%SZ')}", body)
        self.assertIn("SUMMARY:Office Hours: Grigoreta Cojocar & Alice Doe", body)
        self.assertIn("LOCATION:DC508 (Univ Dimitrie Cantemir)", body)
        self.assertIn(f"Agenda: {AGENDA}", body)
        self.assertIn("STATUS:CONFIRMED", body)

    def test_only_the_two_participants_can_download_the_invite(self):
        booking = self._booking()
        path = f"/api/office-hours/bookings/{booking['id']}/invite.ics"
        self.assertEqual(self.client.get(path, headers=OTHER_STUDENT).status_code, 403)
        self.assertEqual(self.client.get(path, headers=OTHER_TEACHER).status_code, 403)
        self.assertEqual(self.client.get(path, headers=TEACHER).status_code, 200)

    def test_a_signed_link_works_without_a_bearer_header(self):
        booking = self._booking()
        grant = self.client.post(f"/api/office-hours/bookings/{booking['id']}/invite-token", headers=STUDENT)
        self.assertEqual(grant.status_code, 200)
        url = grant.json()["url"]
        self.assertEqual(self.client.get(url).status_code, 200)
        self.assertEqual(self.client.get(url.split("?dl=")[0] + "?dl=garbage").status_code, 401)

    def test_a_login_id_in_the_query_is_not_accepted(self):
        booking = self._booking()
        response = self.client.get(f"/api/office-hours/bookings/{booking['id']}/invite.ics?dl=student-1")
        self.assertEqual(response.status_code, 401)

    def test_a_cancelled_consultation_invite_says_so(self):
        booking = self._booking()
        self.client.post(f"/api/office-hours/bookings/{booking['id']}/cancel", json={}, headers=STUDENT)
        body = self.client.get(f"/api/office-hours/bookings/{booking['id']}/invite.ics", headers=STUDENT).text
        self.assertIn("STATUS:CANCELLED", body)


class OfficeHourCancelTests(OfficeHoursApiBase):
    def test_a_teacher_cancels_frees_the_slot_and_notifies_both_participants(self):
        self._publish_rule()
        booking = self._book(self._first_open_slot()).json()

        with patch("main.ws_manager.publish_threadsafe") as publish:
            response = self.client.post(
                f"/api/office-hours/bookings/{booking['id']}/cancel",
                json={"reason": "Moved to Monday"},
                headers=TEACHER,
            )
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["status"], "cancelled")
        self.assertEqual(response.json()["cancelled_by"], "teacher")
        self.assertEqual(response.json()["cancellation_reason"], "Moved to Monday")

        envelope = publish.call_args.args[0]
        self.assertEqual(envelope["type"], "office_hours.updated")
        self.assertCountEqual(publish.call_args.kwargs["user_ids"], ["teacher-1", "student-1"])

        self.assertEqual(self._book(self._first_open_slot(), headers=OTHER_STUDENT).status_code, 201)

    def test_only_participants_can_cancel_and_only_once(self):
        self._publish_rule()
        booking = self._book(self._first_open_slot()).json()
        path = f"/api/office-hours/bookings/{booking['id']}/cancel"
        self.assertEqual(self.client.post(path, json={}, headers=THIRD_STUDENT).status_code, 403)
        self.assertEqual(self.client.post(path, json={}, headers=STUDENT).status_code, 200)
        self.assertEqual(self.client.post(path, json={}, headers=STUDENT).status_code, 409)

    def test_my_bookings_lists_upcoming_and_recently_cancelled_for_both_roles(self):
        self._publish_rule()
        booking = self._book(self._first_open_slot()).json()
        for headers in (TEACHER, STUDENT):
            ids = [item["id"] for item in self.client.get("/api/office-hours/my-bookings", headers=headers).json()]
            self.assertEqual(ids, [booking["id"]])
        self.assertEqual(self.client.get("/api/office-hours/my-bookings", headers=OTHER_STUDENT).json(), [])


class OfficeHourDatabaseGuardTests(OfficeHoursApiBase):
    def _add_booking(self, db, booking_id, student_id, status="confirmed"):
        start = datetime(2030, 1, 7, 12, 0, tzinfo=timezone.utc)
        db.add(
            OfficeHourBooking(
                id=booking_id,
                teacher_id="teacher-1",
                student_id=student_id,
                slot_start=start,
                slot_end=start + timedelta(minutes=15),
                location_type="in_person",
                location_detail="DC508",
                agenda_note=AGENDA,
                status=status,
                created_at=datetime.now(timezone.utc),
            )
        )

    def test_the_index_refuses_a_second_confirmed_booking_for_the_same_teacher_slot(self):
        db = self.SessionLocal()
        try:
            self._add_booking(db, "b-1", "student-1")
            db.commit()
            self._add_booking(db, "b-2", "student-2")
            with self.assertRaises(IntegrityError):
                db.commit()
        finally:
            db.rollback()
            db.close()

    def test_a_cancelled_booking_does_not_block_the_slot(self):
        db = self.SessionLocal()
        try:
            self._add_booking(db, "b-1", "student-1", status="cancelled")
            self._add_booking(db, "b-2", "student-2")
            db.commit()
        finally:
            db.close()


class OfficeHourPureTests(unittest.TestCase):
    def test_a_block_must_hold_at_least_one_fifteen_minute_slot(self):
        self.assertEqual(validate_window("14:00", "14:15"), (time(14, 0), time(14, 15)))
        with self.assertRaises(ValueError):
            validate_window("14:00", "14:10")

    def test_slots_start_on_the_quarter_hour_in_campus_time(self):
        starts = slot_starts_for_day(time(14, 0), time(15, 0), date(2026, 12, 10), TZ)
        self.assertEqual([item.strftime("%H:%M") for item in starts], ["12:00", "12:15", "12:30", "12:45"])

    def test_a_local_time_skipped_by_spring_forward_gets_no_slot(self):
        self.assertEqual(slot_starts_for_day(time(3, 0), time(4, 0), date(2026, 3, 29), TZ), [])

    def test_fall_back_takes_the_first_occurrence_of_an_ambiguous_time(self):
        starts = slot_starts_for_day(time(3, 0), time(3, 30), date(2026, 10, 25), TZ)
        self.assertEqual(
            starts,
            [
                datetime(2026, 10, 25, 0, 0, tzinfo=timezone.utc),
                datetime(2026, 10, 25, 0, 15, tzinfo=timezone.utc),
            ],
        )

    def test_agenda_notes_are_trimmed_and_length_checked(self):
        self.assertEqual(clean_agenda("  Thesis chapter 2 feedback  "), "Thesis chapter 2 feedback")
        with self.assertRaises(ValueError):
            clean_agenda("  hi  ")
        with self.assertRaises(ValueError):
            clean_agenda("x" * 401)

    def test_ics_escapes_text_and_folds_long_lines(self):
        ics = build_booking_ics(
            booking_id="b-9",
            slot_start=datetime(2026, 12, 10, 12, 0, tzinfo=timezone.utc),
            teacher_name="Grigoreta Cojocar",
            student_name="Alice Doe",
            location="DC508 (Univ Dimitrie Cantemir)",
            agenda="Chapter 2, part; one " + "long " * 30,
            cancelled=False,
            now=datetime(2026, 12, 3, 9, 0, tzinfo=timezone.utc),
        )
        self.assertIn("Agenda: Chapter 2\\, part\\; one", ics)
        for line in ics.split("\r\n"):
            self.assertLessEqual(len(line), 75)


if __name__ == "__main__":
    unittest.main()
