# Feature 02 Plan: Free Classroom Finder & Complete Room Occupancy

- **Branch Name:** `feat/v2-free-classroom-finder` (from `v2` after merging `#01`)
- **Depends On:** `v2` baseline (`scraper.py` + `legenda.html`)
- **Consumed By:** Plan 03 (Commute Alerts — relies on fixed Cantemir coords & unified buildings), Plan 05 (Broadcasts — room move validation & occupancy delta), Plan 13 (Exams — room lookup), Plan 14 (Office Hours — room lookup)
- **README Sections to Update:** Scraping Targets (`sali/{room}.html` ingestion), Data Models (`RoomOccupancySlot`, `ClassroomLocation`), API Contracts (`/api/rooms/free`, `/api/rooms/all`), Fixed Cantemir coordinates (`46.7729, 23.6213`)

---

## 1. Goal & Behavior Summary
Give students (and teachers looking for rooms) a **Free Classroom Finder** showing which physical UBB classrooms across FSEGA, Dimitrie Cantemir, Mathematica, Clădirea Centrală, Ploiești, NTT Data, etc. are currently unoccupied, for how long (`"Free until 14:00 (95 min)"` or `"Free for rest of day"`), plus an optional **"Free Soon (Within 15 min)"** toggle, building filter pills, and optional GPS distance sorting. Critically, it scraps UBB's authoritative per-room pages `.../sali/{room}.html` into a dedicated `RoomOccupancySlot` table so rooms occupied by *any* specialization (Romanian CS, Math, Master's) are never falsely listed as free.

---

## 2. Critical Coordinate Fix (`Cantemir`)
Fix the wrong Turda coordinates in [backend/scraper.py](file:///d:/University/sem5/UniTrack/backend/scraper.py):
- Change `"cantemir"` fallback in `get_building_coords()` from `(46.5743, 23.7841, ...)` to **`(46.7729, 23.6213, "Univ Dimitrie Cantemir, etaj 5")`** (real str. Teodor Mihali nr. 56, Cluj-Napoca).
- Update [backend/test_scraper.py](file:///d:/University/sem5/UniTrack/backend/test_scraper.py) assertions (`46.7729`, `23.6213`) and update [README.md](file:///d:/University/sem5/UniTrack/README.md) JSON examples.

---

## 3. Database Models (`backend/models.py`)

### 3.1 `Classroom(Base)` (`__tablename__ = "classrooms"`)
| Column | Type | Constraints / Default | Notes |
| --- | --- | --- | --- |
| `room_code` | `String` | `primary_key=True` | E.g. `"DC508"`, `"C310"`, `"2/I"` |
| `building_name` | `String` | `nullable=False` | Normalized raw/building string from `legenda.html` |
| `building_group` | `String` | `nullable=False, index=True` | Canonical pill label (`"FSEGA"`, `"Dimitrie Cantemir"`, `"Mathematica"`, `"Cladirea Centrala"`, `"Ploiesti"`, `"NTT Data"`, `"Other"`) |
| `target_lat` | `Float` | `nullable=False` | |
| `target_lng` | `Float` | `nullable=False` | |
| `is_excluded` | `Boolean` | `default=False` | `True` for `Virtual`, `Neprecizata`, `Catedra`, online entries |

### 3.2 `RoomOccupancySlot(Base)` (`__tablename__ = "room_occupancy_slots"`)
Lightweight weekly-template table (keeps `ClassSession` fast and unbloated!):

| Column | Type | Constraints / Default | Notes |
| --- | --- | --- | --- |
| `id` | `String` | `primary_key=True` | Deterministic UUIDv5 of `room_code:day_of_week:start_min:end_min:frequency:subject` |
| `room_code` | `String` | `ForeignKey("classrooms.room_code", ondelete="CASCADE"), nullable=False, index=True` | |
| `academic_year` | `Integer` | `nullable=False` | E.g. `2026` |
| `semester` | `Integer` | `nullable=False` | `1` or `2` |
| `day_of_week` | `Integer` | `nullable=False, index=True` | `0=Monday .. 6=Sunday` |
| `start_minute` | `Integer` | `nullable=False` | Minutes since midnight local time (e.g., `600` = `10:00`) |
| `end_minute` | `Integer` | `nullable=False` | Minutes since midnight local time (e.g., `720` = `12:00`) |
| `frequency` | `String` | `nullable=False, default=""` | `""` (every week), `"sapt. 1"` (odd week), `"sapt. 2"` (even week) |
| `subject` | `String` | `nullable=True` | For tooltip context ("Next: Baze de date at 14:00") |
| `formatia` | `String` | `nullable=True` | E.g., `"933/1"`, `"I2"`, `"M1"` |

---

## 4. Scraper Extension (`backend/utils.py` & `backend/scraper.py`)

1. **`utils.py` helpers:**
   - `build_room_timetable_url(room_code: str, academic_year=None, semester=None, today=None) -> str`: returns `f"{build_orar_base_url(...)}/sali/{urllib.parse.quote(room_code.strip())}.html"`.
   - `classify_building_group(location_str: str) -> str`: maps `legenda.html` text into clean filter pills (`FSEGA`, `Dimitrie Cantemir`, `Mathematica`, `Cladirea Centrala`, `Ploiesti`, `NTT Data`, `Litere`, `Other`).
   - `get_teaching_week_for_date(target_date: date, academic_year: Optional[int] = None) -> int`: returns `Optional[int]`: the 1-based teaching week counted from the semester's first Monday (`get_first_semester_monday`; semester 2 uses its own start). It returns `None` before semester start, after semester end, and on dates outside teaching weeks (breaks). `None` never produces a zero or negative week. Callers then skip parity filtering, and `/api/rooms/free` returns `[]` with `teaching_week: null`. Otherwise the value feeds `should_schedule_in_week(slot.frequency, week_num)`.
2. **`scraper.py` functions:**
   - `is_excluded_room(room_code: str, location_str: str) -> bool`: filters out `virtual`, `nepreciz`, `catedra`, `online`, `teams`.
   - `scrape_room_timetable(room_code: str, ...) -> List[Dict]`: fetches `.../sali/{room_code}.html`, parses rows `(Ziua, Orele, Frecventa, Anul/Formatia, Tipul, Disciplina, Cadrul didactic)`, converts `Orele` (`"8-10"` or `"10:00-12:00"` or `"8,00-10,00"`) into `(start_minute, end_minute)`. Filename resolution for room codes containing `/` (`2/I`, `7/II`): try `quote(code, safe="")` (`%2F`) first, then `code.replace("/", "_")`. The first candidate that returns `200` is cached for the process. If every candidate returns `404`, the room is a **skipped room**: log `room_timetable_skipped code=<room> reason=404`, add it to `rooms_skipped`, and continue. A single missing page never aborts the sync.
   - `sync_classrooms_and_occupancy(db, ..., scrape_room_pages: bool = True)`: upserts `Classroom` and replaces `RoomOccupancySlot` rows for the current semester. Called only from `refresh_schedule()` and `POST /api/rooms/sync`. It is **not** called from `POST /api/seed`, which stays deterministic (00 §3.1). Gated by `SCRAPE_ALL_ROOM_TIMETABLES` (default `1`; tests set `0`). Uses `httpx.Client` connection pooling. Returns `{rooms_synced: int, rooms_skipped: [codes]}`.

---

## 5. Backend Availability Logic & Endpoints (`backend/main.py` & `backend/schemas.py`)

### 5.1 Live Occupancy Calculation Service (`backend/room_availability.py`)
**Source of truth:** the `RoomOccupancySlot` weekly template, adjusted by *active* `SessionBroadcast` overrides from Plan 05. Visiting-lab check-ins (`AttendanceRecord.is_makeup_visit=True`) are not `ClassSession`s and create no `RoomOccupancySlot`, so they never add occupancy.

| Active override | Effect on room busy intervals |
| --- | --- |
| `room_change` (`original_room` → `new_room`) | The template slot matched by key `(subject, day_of_week, start_minute, end_minute, formatia)` leaves `original_room` and becomes busy in `new_room` |
| `delayed_start` (`delay_minutes = d`) | The matched slot's busy interval shifts to `[start+d, end+d]` (duration kept) |
| `cancelled` | The matched slot is removed from every room |

If no template slot matches an override's key, the override is ignored for occupancy and logged. Given `at_dt: datetime` (defaults to server `datetime.now(timezone.utc)`, converted to campus local time via `to_campus_time`):
1. Determine `day_of_week`, `now_minutes = hour * 60 + minute`, `teaching_week`, and any **Plan 05 `SessionBroadcast` dynamic room moves** for today (added cleanly as an extension hook or empty set initially, so later when Plan 05 merges, moving a class from `DC508` to `DC504` automatically marks `DC508` free and `DC504` busy!).
2. Load non-excluded `Classroom`s and today's `RoomOccupancySlot`s matching `day_of_week` AND active parity (`should_schedule_in_week`).
3. Merge overlapping/contiguous busy intervals `[(start_min, end_min)]` per room.
4. Compute for each room:
   - **If `now_minutes` is inside a busy interval:** room is currently occupied. Check if interval ends within `<= 15` minutes -> mark `availability_status = "free_soon"` with `free_at_min = busy_end`, `free_in_minutes = busy_end - now_minutes`, `until_min = next_busy_start_after_gap`.
   - **If `now_minutes` is NOT inside any busy interval:** `availability_status = "free_now"`. Find `next_busy_start` (`> now_minutes`):
     - If exists: `free_for_minutes = next_busy_start - now_minutes`, label `"Free until HH:MM (X min)"`.
     - If none later today: `free_for_minutes = None`, label `"Free for rest of day"`.
5. Compute `distance_meters` if query params `lat` & `lng` are provided (via `calculate_distance`).
6. Sorting:
   - Primary: `free_now` before `free_soon`.
   - If `sort_by=distance` and `lat/lng` provided: shortest distance first, tie-broken by longest remaining free window (`"Free for rest of day"` treated as `9999` minutes).
   - Default `sort_by=duration`: longest remaining free window first (`Free for rest of day` or largest `free_for_minutes`), tie-broken alphabetically.

### 5.2 Endpoints
- **`GET /api/rooms/free`** (`Depends(get_current_user_id)`):
  - Query params:
    - `building`: optional string filter (exact `building_group`, e.g. `"FSEGA"`)
    - `include_soon`: `bool = False` (shows `"Free Soon (within 15m)"`)
    - `at`: optional ISO timestamp for testing/preview
    - `lat`, `lng`: optional user coordinates for Haversine proximity
    - `sort_by`: `"duration" | "distance"` (`"duration"` default)
  - Response `List[FreeRoomItem]`:
    `{ room_code, building_name, building_group, target_lat, target_lng, status ("free_now"|"free_soon"), status_label, free_until_time ("14:00"|null), free_for_minutes (int|null), free_in_minutes (int|null), distance_meters (float|null), next_class_subject (str|null) }`
- **`GET /api/rooms/all`** (`Depends(get_current_user_id)`):
  - Returns `List[ClassroomItem]` (all physical rooms & buildings; reused by **Plan 05**, **Plan 13**, **Plan 14** room dropdowns!).
- **`POST /api/rooms/sync`** (`Depends(get_current_teacher)` or admin utility): manual trigger to resync room occupancy without reseeding sessions.

---

## 6. Frontend Implementation

### 6.1 Types & Services
- `frontend/src/types/rooms.ts`: `FreeRoomItem`, `ClassroomItem`, `RoomAvailabilityStatus`.
- `frontend/src/services/roomService.ts`: `getFreeRooms(params)`, `getAllClassrooms()`.

### 6.2 Components (`Clean Light Blue`)
- **`frontend/src/components/FreeClassroomFinder.tsx` + `.css`:**
  - Placed under the `Campus` tab in `DashboardPage.tsx` (and accessible cleanly on `TeacherPage.tsx` under `Planning & Calendar`).
  - **Building Filter Pills:** Horizontal pill bar (`All`, `FSEGA`, `Dimitrie Cantemir`, `Mathematica`, `Cladirea Centrala`, `Ploiesti`, `NTT Data`, dynamically filtered to buildings present).
  - **Controls Row:** Toggle switch `"Show freeing within 15 min"`, Sort toggle (`Longest free window` / `Nearest to me` — triggers browser geolocation one-shot via `getCurrentPosition` from `geolocationService.ts` if permission granted).
  - **Room Cards List:** Each row shows `room_code` bold (`DC508`), building sublabel + distance (`120 m away · Dimitrie Cantemir`), semantic emerald badge (`Free until 14:00 (95 min)` / `Free for rest of day`) or amber badge (`Free at 12:00 (in 8 min) · until 14:00`), and subtle next-class note (`Next: Baze de date at 14:00`).

---

## 7. Testing & Verification
- **Backend (`backend/test_rooms_api.py` + updated `backend/test_scraper.py`):**
  - Fix Cantemir test coords in `test_scraper.py`.
  - Filename fallback (`%2F` then `_`) for `2/I` and `7/II`. A room that returns `404` on both is logged in `rooms_skipped` and the sync finishes. `POST /api/seed` triggers no room scraping. `get_teaching_week_for_date` returns `None` before semester start and in break weeks.
  - Unit tests for `scrape_room_timetable`, virtual/catedra exclusion, odd/even week parity (`sapt. 1` vs `sapt. 2`), `"Free until HH:MM (X min)"`, `"Free for rest of day"`, `"Free Soon <= 15m"`, building filtering, and GPS distance sorting.
- **Frontend (`frontend/tests/freeRooms.test.mjs`):**
  - Mocked API tests + SSR rendering of building filter pills, free-soon amber badge, free-now emerald badge, and distance formatting.
- **Update `README.md` and merge `feat/v2-free-classroom-finder` into `v2`.**
