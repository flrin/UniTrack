"""Local-disk upload storage shared by course resources (feature 06) and lab tickets (feature 09).

Files live under `UPLOAD_DIR` as `{file_id}_{safe_name}`. Only `StoredFile` rows point at them, and a file
is removed from disk only when no row still references it. `ondelete="SET NULL"` on a reference never
deletes the file, so the check here is required.
"""

import mimetypes
import os
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

from fastapi import HTTPException, UploadFile
from sqlalchemy.orm import Session

from models import CourseResource, StoredFile

DEFAULT_UPLOAD_DIR = Path(__file__).resolve().parent / "uploads"
DEFAULT_MAX_UPLOAD_MB = 15.0
CHUNK_BYTES = 64 * 1024

ALLOWED_EXTENSIONS = frozenset({
    ".pdf", ".pptx", ".ppt", ".docx", ".doc", ".txt", ".md",
    ".png", ".jpg", ".jpeg", ".webp", ".zip",
    ".c", ".cpp", ".h", ".py", ".java", ".js", ".ts",
})
# Opened in the browser. Everything else downloads as an attachment.
INLINE_EXTENSIONS = frozenset({".pdf", ".png", ".jpg", ".jpeg", ".webp"})

_CONTENT_TYPES = {
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ".ppt": "application/vnd.ms-powerpoint",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".doc": "application/msword",
    ".zip": "application/zip",
    ".md": "text/markdown",
    ".webp": "image/webp",
    # Source files are served as plain text, never as scripts.
    ".c": "text/plain",
    ".cpp": "text/plain",
    ".h": "text/plain",
    ".py": "text/plain",
    ".java": "text/plain",
    ".js": "text/plain",
    ".ts": "text/plain",
}


def get_upload_dir() -> Path:
    configured = os.getenv("UPLOAD_DIR", "").strip()
    path = Path(configured) if configured else DEFAULT_UPLOAD_DIR
    path.mkdir(parents=True, exist_ok=True)
    return path


def get_max_upload_bytes() -> int:
    raw = os.getenv("MAX_UPLOAD_MB", "").strip()
    try:
        megabytes = float(raw) if raw else DEFAULT_MAX_UPLOAD_MB
    except ValueError:
        megabytes = DEFAULT_MAX_UPLOAD_MB
    return int(megabytes * 1024 * 1024)


def extension_of(name: Optional[str]) -> str:
    return os.path.splitext(os.path.basename(name or ""))[1].lower()


def sanitize_filename(name: Optional[str]) -> str:
    """Keeps the extension, replaces unsafe characters, and caps the length. Never returns an empty name."""
    base = os.path.basename(name or "").strip()
    stem, ext = os.path.splitext(base)
    safe_stem = re.sub(r"[^A-Za-z0-9._-]", "_", stem)[:90].strip("._") or "upload"
    safe_ext = re.sub(r"[^A-Za-z0-9.]", "", ext)[:10]
    return f"{safe_stem}{safe_ext.lower()}"


def content_type_for(name: str) -> str:
    extension = extension_of(name)
    if extension in _CONTENT_TYPES:
        return _CONTENT_TYPES[extension]
    guessed, _ = mimetypes.guess_type(name)
    return guessed or "application/octet-stream"


def is_inline(name: str) -> bool:
    return extension_of(name) in INLINE_EXTENSIONS


def file_path(stored: StoredFile) -> Path:
    return get_upload_dir() / stored.stored_filename


def save_upload(db: Session, uploader_id: str, upload: UploadFile) -> StoredFile:
    """Streams the upload to disk with the size and extension limits, then records a StoredFile row."""
    extension = extension_of(upload.filename)
    if extension not in ALLOWED_EXTENSIONS:
        shown = extension or "no extension"
        raise HTTPException(status_code=415, detail=f"Files of type {shown} are not allowed")

    max_bytes = get_max_upload_bytes()
    safe_name = sanitize_filename(upload.filename)
    file_id = str(uuid.uuid4())
    stored_name = f"{file_id}_{safe_name}"
    target = get_upload_dir() / stored_name

    written = 0
    try:
        with target.open("wb") as out:
            while True:
                chunk = upload.file.read(CHUNK_BYTES)
                if not chunk:
                    break
                written += len(chunk)
                if written > max_bytes:
                    raise HTTPException(
                        status_code=413,
                        detail=f"File is larger than {max_bytes // (1024 * 1024)} MB",
                    )
                out.write(chunk)
        if written == 0:
            raise HTTPException(status_code=422, detail="The file is empty")

        stored = StoredFile(
            id=file_id,
            uploader_id=uploader_id,
            original_filename=safe_name,
            stored_filename=stored_name,
            content_type=content_type_for(safe_name),
            size_bytes=written,
            created_at=datetime.now(timezone.utc),
        )
        db.add(stored)
        db.commit()
        db.refresh(stored)
        return stored
    except BaseException:
        db.rollback()
        target.unlink(missing_ok=True)
        raise


def is_file_referenced(db: Session, file_id: str) -> bool:
    """True while any row still points at the file. Lab tickets (feature 09) add their reference here."""
    return db.query(CourseResource.id).filter(CourseResource.stored_file_id == file_id).first() is not None


def delete_stored_file(db: Session, file_id: str) -> bool:
    """Deletes the row and disk file unless something still references them. Returns True when removed."""
    stored = db.get(StoredFile, file_id)
    if stored is None or is_file_referenced(db, file_id):
        return False
    path = file_path(stored)
    db.delete(stored)
    db.commit()
    path.unlink(missing_ok=True)
    return True
