import os
import shutil
import tempfile
import unittest
from datetime import datetime
from unittest.mock import patch
from urllib.parse import quote

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from database import Base, get_db
from main import app
from models import AttendanceRecord, Classroom, ClassSession, CourseResource, StoredFile, User
from signed_urls import make_download_token, verify_download_token
from storage import get_upload_dir
from auth_support import bearer_value

TEACHER = {"Authorization": bearer_value("teacher-1")}
OTHER_TEACHER = {"Authorization": bearer_value("teacher-2")}
STUDENT = {"Authorization": bearer_value("student-1")}
OUTSIDER = {"Authorization": bearer_value("student-3")}
SUBJECT = "Baze de date"


def _at(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def _session(session_id, start, end, room="DC508"):
    return ClassSession(
        id=session_id,
        subject=SUBJECT,
        start_time=_at(start),
        end_time=_at(end),
        building_name="Univ Dimitrie Cantemir, etaj 5",
        target_lat=46.7729,
        target_lng=23.6213,
        radius_meters=100.0,
        required_group="933/1",
        is_optional=False,
        room=room,
        teacher_name="Grigoreta Cojocar",
        frequency="",
        class_type="Laborator",
    )


class ResourceApiBase(unittest.TestCase):
    def setUp(self):
        self.upload_root = tempfile.mkdtemp(prefix="unitrack-uploads-")
        self.env = patch.dict(os.environ, {
            "UPLOAD_DIR": self.upload_root,
            "UNITRACK_HMAC_SECRET": "test-secret",
            "MAX_UPLOAD_MB": "15",
        })
        self.env.start()

        self.engine = create_engine(
            "sqlite://",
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
            db.add_all([
                User(id="teacher-1", name="Grigoreta Cojocar", role="teacher", group="", optionals=[]),
                User(id="teacher-2", name="Ion Popescu", role="teacher", group="", optionals=[]),
                User(id="student-1", name="Alice Doe", role="student", group="933/1", optionals=[]),
                User(id="student-3", name="Carol Vale", role="student", group="934/1", optionals=[]),
                Classroom(room_code="DC508", building_name="Univ Dimitrie Cantemir, etaj 5",
                          building_group="Dimitrie Cantemir", target_lat=46.7729, target_lng=23.6213),
                _session("s-lab", "2026-11-09T08:00:00Z", "2026-11-09T10:00:00Z"),
                _session("s-lab-2", "2026-11-10T08:00:00Z", "2026-11-10T10:00:00Z"),
                # Attendance: student-1 was present on the first lab only.
                AttendanceRecord(id="att-1", user_id="student-1", class_session_id="s-lab", status="Present"),
            ])
            db.commit()
        finally:
            db.close()

    def tearDown(self):
        app.dependency_overrides.clear()
        self.env.stop()
        shutil.rmtree(self.upload_root, ignore_errors=True)

    def upload(self, name, content=b"%PDF-1.4 test", headers=STUDENT):
        return self.client.post(
            "/api/files/upload",
            files={"file": (name, content, "application/octet-stream")},
            headers=headers,
        )

    def create(self, body, session_id="s-lab", headers=STUDENT):
        return self.client.post(f"/api/sessions/{session_id}/resources", json=body, headers=headers)

    def stored_row(self, file_id):
        db = self.SessionLocal()
        try:
            return db.get(StoredFile, file_id)
        finally:
            db.close()

    def disk_path(self, file_id):
        return get_upload_dir() / self.stored_row(file_id).stored_filename


class UploadAndDownloadTests(ResourceApiBase):
    def test_upload_rejects_oversized_and_forbidden_files(self):
        with patch.dict(os.environ, {"MAX_UPLOAD_MB": "0.001"}):
            response = self.upload("big.pdf", content=b"x" * 4000)
        self.assertEqual(response.status_code, 413, response.text)

        self.assertEqual(self.upload("tool.exe").status_code, 415)
        self.assertEqual(self.upload("empty.pdf", content=b"").status_code, 422)

    def test_valid_upload_downloads_with_auth_only(self):
        response = self.upload("Notite curs.pdf")
        self.assertEqual(response.status_code, 201, response.text)
        body = response.json()
        self.assertEqual(body["filename"], "Notite_curs.pdf")
        self.assertEqual(body["content_type"], "application/pdf")

        download = self.client.get(body["download_url"], headers=STUDENT)
        self.assertEqual(download.status_code, 200)
        self.assertEqual(download.content, b"%PDF-1.4 test")
        self.assertTrue(download.headers["content-disposition"].startswith("inline"))
        self.assertEqual(self.client.get(body["download_url"]).status_code, 401)

    def test_archives_download_as_attachments(self):
        body = self.upload("code.zip", content=b"PK\x03\x04").json()
        response = self.client.get(body["download_url"], headers=STUDENT)
        self.assertTrue(response.headers["content-disposition"].startswith("attachment"))

    def test_download_grant_is_bound_to_file_user_and_time(self):
        file_id = self.upload("slides.pdf").json()["file_id"]
        other_id = self.upload("other.pdf").json()["file_id"]

        grant = self.client.post(f"/api/files/{file_id}/download-token", headers=STUDENT)
        self.assertEqual(grant.status_code, 200, grant.text)
        url = grant.json()["url"]
        self.assertEqual(self.client.get(url).status_code, 200, "a grant works without a header")

        token = url.split("?dl=", 1)[1]
        self.assertEqual(self.client.get(f"/api/files/{other_id}?dl={token}").status_code, 401)
        self.assertEqual(self.client.get(f"/api/files/{file_id}?dl={token[:-2]}xx").status_code, 401)
        self.assertEqual(self.client.get(f"/api/files/{file_id}?dl=student-1").status_code, 401)

        self.assertEqual(
            self.client.post(f"/api/files/{file_id}/download-token", headers=OUTSIDER).status_code,
            403,
        )

    def test_signed_token_expires_and_checks_user(self):
        token = make_download_token("file-1", "student-1", ttl_seconds=10, now=1000)
        self.assertEqual(verify_download_token(token, "file-1", now=1005), "student-1")
        self.assertIsNone(verify_download_token(token, "file-1", now=1010))
        self.assertIsNone(verify_download_token(token, "file-2", now=1005))
        self.assertIsNone(verify_download_token("not-a-token", "file-1", now=1005))


class ResourceRuleTests(ResourceApiBase):
    def test_attendance_flag_is_a_snapshot_of_presence_on_that_date(self):
        attended = self.create({"title": "Notite", "resource_type": "student_notes", "external_url": "https://example.org/a"})
        self.assertEqual(attended.status_code, 201, attended.text)
        self.assertTrue(attended.json()["author_attended_session"])

        absent = self.create(
            {"title": "Notite 2", "resource_type": "student_notes", "external_url": "https://example.org/b"},
            session_id="s-lab-2",
        )
        self.assertEqual(absent.status_code, 201, absent.text)
        self.assertFalse(absent.json()["author_attended_session"])

    def test_students_share_notes_but_not_official_material(self):
        self.assertEqual(
            self.create({"title": "Slide", "resource_type": "slides", "external_url": "https://example.org"}).status_code,
            422,
        )
        self.assertEqual(
            self.create({"title": "Fara nimic", "resource_type": "link"}).status_code,
            422,
            "a resource needs a file or a URL",
        )
        self.assertEqual(
            self.create({"title": "Ftp", "resource_type": "link", "external_url": "ftp://example.org"}).status_code,
            422,
        )

    def test_students_can_attach_only_their_own_files(self):
        other_file = self.upload("teacher.pdf", headers=TEACHER).json()["file_id"]
        response = self.create({"title": "Furat", "resource_type": "study_guide", "stored_file_id": other_file})
        self.assertEqual(response.status_code, 403)

    def test_teacher_posts_are_verified_and_only_subject_teachers_can_verify_and_pin(self):
        posted = self.create(
            {"title": "Laborator 3", "resource_type": "lab_sheet", "external_url": "https://example.org/lab3"},
            headers=TEACHER,
        )
        self.assertEqual(posted.status_code, 201, posted.text)
        self.assertTrue(posted.json()["is_teacher_verified"])
        self.assertTrue(posted.json()["can_verify"])

        note = self.create({"title": "Notite", "resource_type": "student_notes", "external_url": "https://example.org/n"})
        note_id = note.json()["id"]
        self.assertFalse(note.json()["is_teacher_verified"])

        verified = self.client.patch(
            f"/api/teacher/resources/{note_id}/verify",
            json={"is_teacher_verified": True, "is_pinned": True},
            headers=TEACHER,
        )
        self.assertEqual(verified.status_code, 200, verified.text)
        self.assertTrue(verified.json()["is_teacher_verified"])
        self.assertTrue(verified.json()["is_pinned"])

        payload = {"is_teacher_verified": False}
        self.assertEqual(
            self.client.patch(f"/api/teacher/resources/{note_id}/verify", json=payload, headers=OTHER_TEACHER).status_code,
            403,
        )
        self.assertEqual(
            self.client.patch(f"/api/teacher/resources/{note_id}/verify", json=payload, headers=STUDENT).status_code,
            403,
        )

    def test_outsiders_cannot_read_or_post_to_a_class(self):
        self.assertEqual(self.client.get("/api/sessions/s-lab/resources", headers=OUTSIDER).status_code, 403)
        self.assertEqual(
            self.create({"title": "x", "resource_type": "link", "external_url": "https://example.org"}, headers=OUTSIDER).status_code,
            403,
        )

    def test_delete_keeps_the_file_while_another_resource_uses_it(self):
        file_id = self.upload("notite.pdf").json()["file_id"]
        first = self.create({"title": "A", "resource_type": "student_notes", "stored_file_id": file_id}).json()["id"]
        second = self.create({"title": "B", "resource_type": "study_guide", "stored_file_id": file_id}).json()["id"]
        path = self.disk_path(file_id)
        self.assertTrue(path.exists())

        first_delete = self.client.delete(f"/api/resources/{first}", headers=STUDENT)
        self.assertEqual(first_delete.status_code, 200, first_delete.text)
        self.assertFalse(first_delete.json()["file_removed"])
        self.assertTrue(path.exists())

        second_delete = self.client.delete(f"/api/resources/{second}", headers=STUDENT)
        self.assertTrue(second_delete.json()["file_removed"])
        self.assertFalse(path.exists())
        self.assertIsNone(self.stored_row(file_id))

    def test_only_the_author_or_a_subject_teacher_can_delete(self):
        resource_id = self.create({"title": "Link", "resource_type": "link", "external_url": "https://example.org"}).json()["id"]
        self.assertEqual(self.client.delete(f"/api/resources/{resource_id}", headers=OTHER_TEACHER).status_code, 403)
        self.assertEqual(self.client.delete(f"/api/resources/{resource_id}", headers=TEACHER).status_code, 200)

    def test_class_list_puts_pinned_and_verified_items_first(self):
        self.create({"title": "Plain", "resource_type": "link", "external_url": "https://example.org/1"})
        verified_id = self.create(
            {"title": "Official", "resource_type": "lab_sheet", "external_url": "https://example.org/2"},
            headers=TEACHER,
        ).json()["id"]
        self.client.patch(f"/api/teacher/resources/{verified_id}/verify", json={"is_teacher_verified": True, "is_pinned": True}, headers=TEACHER)
        items = self.client.get("/api/sessions/s-lab/resources", headers=STUDENT).json()
        self.assertEqual(items[0]["title"], "Official")
        self.assertEqual(items[1]["title"], "Plain")


class SubjectLibraryTests(ResourceApiBase):
    def test_library_aggregates_every_date_and_filters(self):
        self.create({"title": "Notite 1", "resource_type": "student_notes", "external_url": "https://example.org/1"})
        self.create({"title": "Ghid", "resource_type": "study_guide", "external_url": "https://example.org/2"}, session_id="s-lab-2")
        self.create({"title": "Slide oficial", "resource_type": "slides", "external_url": "https://example.org/3"}, session_id="s-lab-2", headers=TEACHER)

        path = f"/api/subjects/{quote(SUBJECT)}/resources"
        everything = self.client.get(path, headers=STUDENT)
        self.assertEqual(everything.status_code, 200, everything.text)
        self.assertEqual(len(everything.json()), 3)
        self.assertEqual(everything.json()[0]["session_date"], "2026-11-10", "newest class date first")

        notes = self.client.get(path, params={"resource_type": "study_guide"}, headers=STUDENT).json()
        self.assertEqual([item["title"] for item in notes], ["Ghid"])

        verified = self.client.get(path, params={"verified_only": "true"}, headers=STUDENT).json()
        self.assertEqual([item["title"] for item in verified], ["Slide oficial"])

        searched = self.client.get(path, params={"search": "notite"}, headers=STUDENT).json()
        self.assertEqual([item["title"] for item in searched], ["Notite 1"])

    def test_library_is_limited_to_people_who_teach_or_take_the_subject(self):
        path = f"/api/subjects/{quote(SUBJECT)}/resources"
        self.assertEqual(self.client.get(path, headers=OUTSIDER).status_code, 403)
        self.assertEqual(self.client.get(path, headers=OTHER_TEACHER).status_code, 403)
        self.assertEqual(self.client.get(path, headers=TEACHER).status_code, 200)


if __name__ == "__main__":
    unittest.main()
