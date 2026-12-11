# Feature 03 Plan: Cross-Campus Commute & Leave-Now Alerts

- **Branch Name:** `feat/v2-commute-alerts` (from `v2` after merging `#02`)
- **Depends On:** `#02` (accurate Cantemir & UBB building coordinates)
- **Consumed By:** Plans 04, 05, 09, 14 (establishes `frontend/src/services/notificationService.ts` + in-app alert banner + `NotificationSettings` preference control)
- **README Sections to Update:** API Contracts (`/api/student/commute`), Env Vars (`GOOGLE_MAPS_API_KEY` optional Distance Matrix usage & `COMMUTE_BUFFER_MINUTES`), Student Dashboard Flow (Leave-Now Alerts + Browser Notification opt-in)

---

## 1. Goal & Behavior Summary
Automatically detect consecutive ("back-to-back") same-day classes in **different physical buildings** where `0 <= (next.start_time - prev.end_time) <= 60 minutes` (skipping virtual/unassigned locations). Estimate both walking and bus travel times, flag `tight_connection: true` whenever travel time exceeds the gap, surface a clear **Commute Card** on `DashboardPage` (`Today & Map` tab), and fire a **Browser Notification + in-app banner** 5 minutes before `leave_by_time` and when `now >= leave_by_time`.

---

## 2. Database Model (`backend/models.py`)

### 2.1 `TravelTimeCache(Base)` (`__tablename__ = "travel_time_cache"`)
Caches `(origin_key, dest_key)` pairs so Distance Matrix API calls (if `GOOGLE_MAPS_API_KEY` is configured) are called at most once per campus building pair and reused across all students:

| Column | Type | Constraints / Default | Notes |
| --- | --- | --- | --- |
| `id` | `String` | `primary_key=True` | `f"{origin_key}->{dest_key}"` |
| `origin_name` | `String` | `nullable=False` | Normalized building group/name |
| `dest_name` | `String` | `nullable=False` | |
| `distance_meters` | `Float` | `nullable=False` | Straight-line or route distance |
| `walking_minutes` | `Integer` | `nullable=False` | Rounded up integer minutes |
| `bus_minutes` | `Integer` | `nullable=False` | Includes boarding/wait buffer |
| `source` | `String` | `nullable=False, default="heuristic"` | `"heuristic"` or `"google_distance_matrix"` |
| `updated_at` | `DateTime(timezone=True)` | `nullable=False` | Cache TTL e.g. 30 days |

---

## 3. Pydantic Schemas (`backend/schemas.py`)
```python
class CommuteLegItem(BaseModel):
    from_class_id: str
    from_subject: str
    from_building: str
    from_room: Optional[str] = None
    from_end_time: datetime
    to_class_id: str
    to_subject: str
    to_building: str
    to_room: Optional[str] = None
    to_start_time: datetime
    gap_minutes: int
    distance_meters: int
    walking_minutes: int
    bus_minutes: int
    recommended_mode: Literal["walk", "bus"]
    recommended_minutes: int
    buffer_minutes: int
    leave_by_time: datetime
    tight_connection: bool
    source: Literal["heuristic", "google_distance_matrix"]
```

---

## 4. Backend Travel Estimator & Endpoint (`backend/commute.py` + `backend/main.py`)

### 4.1 Building Equality & Virtual Room Filtering
- Treat classes as virtual/ignorable if `building_name` / `room` contains `"virtual"`, `"nepreciz"`, `"online"`, or `"teams"`.
- **Same building** = straight-line distance between the two session coordinates `< 80 m` (`SAME_BUILDING_RADIUS_M = 80`). Group names are not used, so no alert is created for same-building pairs, and a distance check cannot be fooled by shared group labels. Note: **Dimitrie Cantemir** (`46.7729, 23.6213`) and **FSEGA** (`46.7732, 23.6236`) are ~180 m apart, above the 80 m threshold. Cantemir → FSEGA is therefore always computed as a commute (a short walk, usually not tight). Test this pair explicitly.

### 4.2 Heuristic + Optional Google Distance Matrix
1. **Heuristic Formula (`distance_m = calculate_distance(lat1, lng1, lat2, lng2)`):**
   - `walking_distance_m = distance_m * 1.30` (street grid factor)
   - `walking_minutes = max(2, math.ceil(walking_distance_m / 80.0))` (~4.8 km/h = 80 m/min)
   - `bus_distance_m = distance_m * 1.35`
   - `bus_minutes = max(5, 6 + math.ceil(bus_distance_m / 300.0))` (6-minute Cluj wait/boarding buffer + ~18 km/h average urban bus speed)
   - If `distance_m <= 600` -> `recommended_mode = "walk"` (wait for bus takes longer), else pick `min(walking_minutes, bus_minutes)`.
2. **Google Maps Distance Matrix API (optional when `GOOGLE_MAPS_API_KEY` env var is set):**
   - Query cache first (`TravelTimeCache`). On miss, query `https://maps.googleapis.com/maps/api/distancematrix/json` for `mode=walking` and `mode=transit` with `5.0s` timeout; on HTTP/API error silently fall back to heuristic. Persist in `TravelTimeCache`.
3. **Buffer & Leave-By Calculation:**
   - Default `buffer_minutes = int(os.getenv("COMMUTE_BUFFER_MINUTES", "5"))`.
   - `leave_by_time = to_start_time - timedelta(minutes=(recommended_minutes + buffer_minutes))`.
   - `tight_connection = recommended_minutes > gap_minutes`.

### 4.3 Endpoint
- **`GET /api/student/commutes`** (`Depends(get_current_user_id)`):
  - Optional query `?date=YYYY-MM-DD` (defaults to today in `CAMPUS_TIMEZONE`), `?buffer_minutes=5`.
  - Fetches student's regular `ClassSession`s for that local campus day, sorts by `start_time`, scans adjacent pairs `(prev, next)`, calculates `gap = int((next.start - prev.end).total_seconds() // 60)`.
  - Includes pair whenever `0 <= gap <= 60` and different physical buildings.
  - Returns `List[CommuteLegItem]`.

---

## 5. Shared Notification Infrastructure + Commute Frontend

### 5.1 Shared Browser Notification Service (`frontend/src/services/notificationService.ts`)
- Export `getNotificationPermission()`, `requestNotificationPermission()`, and `sendBrowserNotification(title: string, options: { body: string; tag: string })`.
- Guard `typeof window !== 'undefined' && 'Notification' in window`. Deduplicate repeated alerts in `sessionStorage` / in-memory Set by `tag` so polling/1s `useNow` ticks never spam duplicate popups! Tags include the campus-local date and leave-by time, so a recurring weekly class fires again next week: `commuteTag(kind, leg)` returns `` `commute-${kind}-${leg.to_class_id}-${localDate}-${leg.leave_by_time}` ``. Entries from earlier days are pruned from `sessionStorage`.
- Create reusable `frontend/src/components/NotificationPermissionBar.tsx` + `ToastBanner.tsx`: shows a subtle inline prompt inside `DashboardPage` / `TeacherPage` (`"Enable browser notifications for class broadcasts, leave-now alerts & lab queue turns"`) if permission is `'default'`, and renders visible in-app alert banners regardless of browser permission.

### 5.2 Commute Card & Timer (`frontend/src/components/CommuteAlertCard.tsx` + `.css`)
- Poll/fetch `GET /api/student/commutes` alongside `getStudentSchedule` in `DashboardPage.tsx`.
- Evaluate against `useNow()`:
  - **Upcoming Commute:** shows `"Ploiești (Mathematica) → Teodor Mihali (FSEGA): ~26 min walk · ~16 min bus · Leave by 11:39"`
  - **Tight Connection Warning** (`tight_connection === true`): rose warning pill (`"Tight gap (20 min gap vs 26 min walk)"`).
  - **5-Min Heads-Up (`leave_by_time - 5m <= now < leave_by_time`):** amber highlight `"Get ready to leave in X min"`, triggers `sendBrowserNotification(..., tag: commuteTag('warn', leg))`.
  - **Leave-Now Active (`leave_by_time <= now < to_start_time`):** prominent urgent banner `"Leave now for ${to_subject} in ${to_room}!"`, triggers `sendBrowserNotification(..., tag: commuteTag('now', leg))` + shows `"Open in Maps"` external link (`https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`).

---

## 6. Testing & Verification
- **Backend (`backend/test_commute_api.py`):**
  1. Same building back-to-back -> no commute returned.
  2. Gap > 60 min (e.g. 120 min break) -> no commute returned.
  3. Cantemir (`46.7729, 23.6213`) -> Mathematica (`46.7766, 23.5938`) with 20 min gap -> calculates distance (~2.1 km), walking vs bus times, `leave_by_time`, `tight_connection=True`.
  4. Optional Google Distance Matrix mock + `TravelTimeCache` hit verification + failure fallback to heuristic.
- **Frontend (`frontend/tests/commuteAndNotifications.test.mjs`):**
  - Tests `notificationService` deduplication + SSR safety (missing `window.Notification`), and that the same class on the next week produces a new tag.
  - Tests `CommuteAlertCard` states: calm upcoming, 5-min heads-up, active Leave Now, tight connection warning.
- **Update `README.md` and merge `feat/v2-commute-alerts` into `v2`.**
