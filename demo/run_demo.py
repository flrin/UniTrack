"""Records the UniTrack demo video: a student and a teacher, scene by scene, then stitches it together.

Run from the repo root (after installing demo/requirements-demo.txt into backend/venv):
    backend\\venv\\Scripts\\python.exe demo\\run_demo.py

What it does:
  1. Seeds demo/demo.db (seed_demo.py), so the lab is running right now.
  2. Starts the API on :8000 and Vite on :5173 against that database, then stops them at the end.
  3. Signs in by minting sessions for the seeded users (Microsoft sign-in is bypassed for the demo).
  4. Records each scene with two pages (one per role) and puts them side by side with ffmpeg.
Output: demo/out/unitrack-demo.mp4 (per-scene clips are kept in demo/out/clips).
"""

import os
import re
import shutil
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

DEMO_DIR = Path(__file__).resolve().parent
ROOT = DEMO_DIR.parent
BACKEND = ROOT / "backend"
FRONTEND = ROOT / "frontend"
OUT = DEMO_DIR / "out"
CLIPS = OUT / "clips"
DEMO_DB = DEMO_DIR / "demo.db"

API = "http://localhost:8000"
WEB = "http://localhost:5173"
SESSION_SECRET = "demo-session-secret-0123456789abcdefghijklmnop"
HMAC_SECRET = "demo-hmac-secret-0123456789abcdef"
CAMPUS = {"latitude": 46.7679, "longitude": 23.5898}

STUDENT_ID = "demo-student-alice"
PEER_ID = "demo-student-bob"
TEACHER_ID = "demo-teacher-ana"
STUDENT_KEY = "unitrack.auth.token"
TEACHER_KEY = "unitrack.auth.teacher.token"
CONFIG_KEY = "unitrack.student.config"

VIEWPORT = {"width": 1280, "height": 720}


def log(message: str) -> None:
    print(f"[demo] {message}", flush=True)


def wait_for_http(url: str, timeout: float = 60.0) -> None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=3):
                return
        except Exception:
            time.sleep(1)
    raise RuntimeError(f"{url} did not start")


def mint_token(user_id: str) -> str:
    """Session token for a seeded user, signed with the same secret the API process uses."""
    os.environ["UNITRACK_SESSION_SECRET"] = SESSION_SECRET
    sys.path.insert(0, str(BACKEND))
    import session_tokens  # noqa: E402

    return session_tokens.issue_session(user_id, 0)


def start_servers() -> list:
    env = {
        **os.environ,
        "DATABASE_URL": f"sqlite:///{DEMO_DB.as_posix()}",
        "UNITRACK_SESSION_SECRET": SESSION_SECRET,
        "UNITRACK_HMAC_SECRET": HMAC_SECRET,
        "NEWS_REFRESH_MINUTES": "0",
        "SCRAPE_ALL_ROOM_TIMETABLES": "0",
    }
    api_log = open(OUT / "api.log", "w", encoding="utf-8")
    web_log = open(OUT / "vite.log", "w", encoding="utf-8")
    api = subprocess.Popen(
        [str(BACKEND / "venv" / "Scripts" / "python.exe"), "-m", "uvicorn", "main:app", "--port", "8000"],
        cwd=BACKEND,
        env=env,
        stdout=api_log,
        stderr=subprocess.STDOUT,
    )
    web = subprocess.Popen(
        ["npx", "vite", "--port", "5173", "--strictPort"],
        cwd=FRONTEND,
        stdout=web_log,
        stderr=subprocess.STDOUT,
        shell=True,
    )
    wait_for_http(f"{API}/docs")
    wait_for_http(WEB)
    return [api, web]


def stop_servers(procs: list) -> None:
    for proc in procs:
        proc.terminate()
    for proc in procs:
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()


CAPTION_JS = """(text) => {
  let el = document.getElementById('demo-caption');
  if (!el) {
    el = document.createElement('div');
    el.id = 'demo-caption';
    Object.assign(el.style, {
      position: 'fixed', left: '0', right: '0', bottom: '0', zIndex: '2147483647',
      background: 'rgba(20,24,40,0.88)', color: '#fff', font: '600 18px system-ui, sans-serif',
      padding: '12px 18px', pointerEvents: 'none',
    });
    document.body.appendChild(el);
  }
  el.textContent = text;
}"""


class Demo:
    """Holds the two browser contexts. Each scene opens one page per role; the videos are saved on close."""

    def __init__(self, playwright):
        self.browser = playwright.chromium.launch(headless=True)
        self.browser.new_context  # contexts below set their own default timeout
        self.student_ctx = self.browser.new_context(
            viewport=VIEWPORT,
            record_video_dir=str(CLIPS),
            record_video_size=VIEWPORT,
            geolocation=CAMPUS,
            permissions=["geolocation"],
            locale="en-US",
        )
        self.student_ctx.add_init_script(
            f"if (!localStorage.getItem('{STUDENT_KEY}')) localStorage.setItem('{STUDENT_KEY}', '{mint_token(STUDENT_ID)}');"
            f"localStorage.setItem('{CONFIG_KEY}', JSON.stringify({{group: '933/1', optionals: ['Cloud Computing']}}));"
        )
        self.teacher_ctx = self.browser.new_context(
            viewport=VIEWPORT,
            record_video_dir=str(CLIPS),
            record_video_size=VIEWPORT,
            locale="en-US",
        )
        self.teacher_ctx.add_init_script(
            f"if (!localStorage.getItem('{TEACHER_KEY}')) localStorage.setItem('{TEACHER_KEY}', '{mint_token(TEACHER_ID)}');"
        )

        for ctx in (self.student_ctx, self.teacher_ctx):
            ctx.set_default_timeout(4000)

    def close(self) -> None:
        self.student_ctx.close()
        self.teacher_ctx.close()
        self.browser.close()


def caption(page, text: str) -> None:
    try:
        page.evaluate(CAPTION_JS, text)
    except Exception:
        pass


def step(name: str, action) -> None:
    """Runs one UI step. A failed step is logged and skipped so the rest of the scene still records."""
    try:
        action()
    except Exception as exc:  # noqa: BLE001 - the demo keeps going; the log shows what to fix
        log(f"step failed: {name}: {str(exc).splitlines()[0]}")


def click_section(page, category: str, section: str) -> None:
    page.get_by_role("button", name=category, exact=True).click()
    page.get_by_role("button", name=section, exact=True).click()
    page.wait_for_timeout(1200)


def open_pages(demo: Demo, student_path: str | None, teacher_path: str | None):
    student = demo.student_ctx.new_page() if student_path else None
    teacher = demo.teacher_ctx.new_page() if teacher_path else None
    if student:
        student.goto(WEB + student_path)
        student.wait_for_load_state("networkidle")
        caption(student, "")
    if teacher:
        teacher.goto(WEB + teacher_path)
        teacher.wait_for_load_state("networkidle")
        caption(teacher, "")
    return student, teacher


def close_pages(pages: list) -> list[str]:
    paths = []
    for page in pages:
        if page is None:
            continue
        video = page.video
        page.close()
        paths.append(str(video.path()))
    return paths


# ---------------------------------------------------------------------------
# Scenes. Each one returns the clip paths it recorded: (student_clip, teacher_clip) (None if unused).
# ---------------------------------------------------------------------------

def scene_student_schedule(demo: Demo):
    student, _ = open_pages(demo, "/", None)
    caption(student, "Student: today's classes. Attendance is tracked from your location during class.")
    student.wait_for_timeout(2500)
    step("open today's classes", lambda: student.get_by_role("button", name="Today's classes", exact=True).click())
    student.wait_for_timeout(2500)
    caption(student, "Class building map and commute alerts show where to go and when to leave.")
    step("open class building", lambda: click_section(student, "Today", "Class building"))
    student.wait_for_timeout(2500)
    step("open commute alert", lambda: click_section(student, "Today", "Commute alert"))
    student.wait_for_timeout(2500)
    return close_pages([student])


def scene_teacher_roster(demo: Demo):
    _, teacher = open_pages(demo, None, "/teacher")
    caption(teacher, "Teacher: live roster. Students appear as they check in, and you can override attendance.")
    teacher.wait_for_timeout(2000)
    step("open roster", lambda: click_section(teacher, "Class", "Roster"))
    teacher.wait_for_timeout(3000)
    return close_pages([teacher])


def scene_live_attendance_and_broadcast(demo: Demo):
    student, teacher = open_pages(demo, "/", "/teacher")
    caption(teacher, "Teacher: open the lab and check the roster. Alice is already present.")
    step("teacher roster", lambda: click_section(teacher, "Class", "Roster"))
    teacher.wait_for_timeout(2000)
    caption(teacher, "Teacher: post a broadcast. It reaches every student in the group instantly.")
    step("teacher opens broadcasts", lambda: click_section(teacher, "Messages", "Broadcasts"))
    step("type broadcast", lambda: teacher.locator("textarea").first.fill("Lab starts 10 minutes late, bring your laptops."))
    step("send broadcast", lambda: teacher.get_by_role("button").filter(has_text="Send").first.click())
    caption(student, "Student: the broadcast arrives live, without reloading.")
    student.wait_for_timeout(4000)
    return close_pages([student, teacher])


def scene_poll(demo: Demo):
    student, teacher = open_pages(demo, "/", "/teacher")
    caption(teacher, "Teacher: open a live poll or pop quiz for the class.")
    step("teacher poll", lambda: click_section(teacher, "Class", "Live poll or quiz"))
    step("new poll", lambda: teacher.get_by_role("button", name="New poll or quiz").click())
    step("poll question", lambda: teacher.locator("input[type=text], textarea").first.fill("Which index type does B-tree use?"))
    step("poll option 1", lambda: teacher.locator("input[placeholder='Option 1']").fill("B-tree"))
    step("poll option 2", lambda: teacher.locator("input[placeholder='Option 2']").fill("Hash table"))
    step("mark correct option", lambda: teacher.locator("input[type=checkbox]").first.check())
    step("open poll", lambda: teacher.get_by_role("button", name="Open to students").click())
    caption(student, "Student: answers from the dashboard. Results update live for the teacher.")
    step("student poll", lambda: click_section(student, "Class", "Live poll or quiz"))
    step("student answers", lambda: student.get_by_label("B-tree").check())
    step("submit answer", lambda: student.get_by_role("button", name="Submit answer").click())
    student.wait_for_timeout(1500)
    student.wait_for_timeout(2000)
    teacher.wait_for_timeout(2500)
    return close_pages([student, teacher])


def scene_anonymous_qa(demo: Demo):
    student, teacher = open_pages(demo, "/", "/teacher")
    caption(student, "Student: ask a question anonymously in the Q&A wall.")
    step("student Q&A", lambda: click_section(student, "Class", "Anonymous Q&A"))
    step("ask", lambda: student.locator("textarea[placeholder^='Ask a question']").fill(
        "Can we use the lab VM for the homework?"))
    step("post question", lambda: student.get_by_role("button", name="Post question").click())
    student.wait_for_timeout(1500)
    caption(teacher, "Teacher: reviews anonymous questions, ranked by upvotes.")
    step("teacher Q&A", lambda: click_section(teacher, "Class", "Anonymous Q&A"))
    step("past questions", lambda: teacher.get_by_role("button", name="Past questions").click())
    teacher.wait_for_timeout(2500)
    teacher.wait_for_timeout(2500)
    return close_pages([student, teacher])


def scene_lab_queue(demo: Demo):
    student, teacher = open_pages(demo, "/", "/teacher")
    caption(student, "Student: join the lab demo queue. Your position updates live.")
    step("student queue", lambda: click_section(student, "Class", "Lab demo queue"))
    step("queue note", lambda: student.locator("textarea").first.fill("Exercise 3, sorting"))
    step("join queue", lambda: student.get_by_role("button").filter(has_text="Join").first.click())
    caption(teacher, "Teacher: calls the next student and grades the checkpoint.")
    step("teacher queue", lambda: click_section(teacher, "Class", "Lab queue"))
    step("call next", lambda: teacher.get_by_role("button").filter(has_text="Call").first.click())
    teacher.wait_for_timeout(2000)
    step("complete and call next", lambda: teacher.get_by_role("button", name="Complete & call next").click())
    student.wait_for_timeout(2500)
    return close_pages([student, teacher])


def scene_progress(demo: Demo):
    student, _ = open_pages(demo, "/", None)
    caption(student, "Student progress: subject activity and scores, from attendance and lab milestones.")
    step("subject scores", lambda: click_section(student, "Progress", "Subject activity & scores"))
    student.wait_for_timeout(3000)
    caption(student, "Elective reviews from classmates who took the course, and exams with retake sessions.")
    step("elective reviews", lambda: click_section(student, "Progress", "Elective reviews"))
    student.wait_for_timeout(2500)
    step("exams", lambda: click_section(student, "Progress", "Exams & retakes"))
    student.wait_for_timeout(2500)
    return close_pages([student])


def scene_campus(demo: Demo):
    student, _ = open_pages(demo, "/", None)
    caption(student, "Campus: book office hours with your teacher.")
    step("office hours", lambda: click_section(student, "Campus", "Office hours"))
    student.wait_for_timeout(2500)
    caption(student, "Free classrooms, faculty news and the resource library.")
    step("free rooms", lambda: click_section(student, "Campus", "Free classrooms"))
    student.wait_for_timeout(2000)
    step("faculty news", lambda: click_section(student, "Campus", "Faculty news"))
    student.wait_for_timeout(2000)
    step("resources", lambda: click_section(student, "Campus", "Resource library"))
    student.wait_for_timeout(2000)
    return close_pages([student])


def scene_account(demo: Demo):
    student, _ = open_pages(demo, "/", None)
    caption(student, "Calendar sync: subscribe to your classes in your phone or calendar app.")
    step("calendar sync", lambda: click_section(student, "Account", "Calendar sync"))
    student.wait_for_timeout(3000)
    return close_pages([student])


SCENES = [
    ("student-schedule", scene_student_schedule),
    ("teacher-roster", scene_teacher_roster),
    ("broadcast", scene_live_attendance_and_broadcast),
    ("poll", scene_poll),
    ("anonymous-qa", scene_anonymous_qa),
    ("lab-queue", scene_lab_queue),
    ("progress", scene_progress),
    ("campus", scene_campus),
    ("account", scene_account),
]


def stitch(clips: list[tuple[str, list[str]]], ffmpeg: str) -> Path:
    """clips: (scene name, [student clip, teacher clip]). Puts the two roles side by side per scene."""
    scene_files = []
    for name, paths in clips:
        paths = [p for p in paths if p]
        target = OUT / f"scene-{name}.mp4"
        if len(paths) == 2:
            args = [ffmpeg, "-y", "-i", paths[0], "-i", paths[1], "-filter_complex", "[0:v][1:v]hstack=inputs=2",
                    "-shortest"]
        else:
            args = [ffmpeg, "-y", "-i", paths[0]]
        subprocess.run([*args, "-c:v", "libx264", "-pix_fmt", "yuv420p", str(target)], check=True,
                       capture_output=True)
        scene_files.append(target)
    listing = OUT / "concat.txt"
    listing.write_text("".join(f"file '{p.as_posix()}'\n" for p in scene_files), encoding="utf-8")
    final = OUT / "unitrack-demo.mp4"
    subprocess.run([ffmpeg, "-y", "-f", "concat", "-safe", "0", "-i", str(listing), "-c:v", "libx264",
                    "-pix_fmt", "yuv420p", str(final)], check=True, capture_output=True)
    return final


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    if CLIPS.exists():
        shutil.rmtree(CLIPS)
    CLIPS.mkdir(parents=True)

    subprocess.run([str(BACKEND / "venv" / "Scripts" / "python.exe"), str(DEMO_DIR / "seed_demo.py")], check=True)
    procs = start_servers()
    recorded: list[tuple[str, list[str]]] = []
    try:
        from playwright.sync_api import sync_playwright

        with sync_playwright() as playwright:
            demo = Demo(playwright)
            try:
                for name, scene in SCENES:
                    log(f"scene {name}")
                    recorded.append((name, scene(demo)))
            finally:
                demo.close()
    finally:
        stop_servers(procs)

    import imageio_ffmpeg

    final = stitch(recorded, imageio_ffmpeg.get_ffmpeg_exe())
    log(f"wrote {final}")


if __name__ == "__main__":
    main()
