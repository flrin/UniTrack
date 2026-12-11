"""Back-to-back class commutes between different campus buildings (feature 03).

Travel times come from a distance heuristic, or from the Google Distance Matrix API when
GOOGLE_MAPS_API_KEY is set. Google results are cached per building pair in TravelTimeCache.
"""

import math
import os
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Dict, List, Optional, Tuple

import httpx
from sqlalchemy.orm import Session

from models import ClassSession, TravelTimeCache
from schemas import CommuteLegItem
from utils import calculate_distance, ensure_utc

VIRTUAL_MARKERS: Tuple[str, ...] = ("virtual", "nepreciz", "online", "teams")
SAME_BUILDING_RADIUS_M = 80.0
MAX_GAP_MINUTES = 60
WALK_DISTANCE_FACTOR = 1.30  # street grid
WALK_METERS_PER_MINUTE = 80.0  # ~4.8 km/h
BUS_DISTANCE_FACTOR = 1.35
BUS_BOARDING_MINUTES = 6  # wait and boarding buffer
BUS_METERS_PER_MINUTE = 300.0  # ~18 km/h average urban speed
WALK_PREFERRED_MAX_M = 600.0
CACHE_TTL = timedelta(days=30)
DISTANCE_MATRIX_URL = "https://maps.googleapis.com/maps/api/distancematrix/json"
DISTANCE_MATRIX_TIMEOUT_S = 5.0


@dataclass(frozen=True)
class TravelEstimate:
    distance_meters: int
    walking_minutes: int
    bus_minutes: int
    source: str  # "heuristic" | "google_distance_matrix"


def is_virtual_session(session: ClassSession) -> bool:
    text = f"{session.building_name or ''} {session.room or ''}".lower()
    return any(marker in text for marker in VIRTUAL_MARKERS)


def is_same_building(first: ClassSession, second: ClassSession) -> bool:
    distance = calculate_distance(
        first.target_lat, first.target_lng, second.target_lat, second.target_lng
    )
    return distance < SAME_BUILDING_RADIUS_M


def heuristic_estimate(distance_m: float) -> TravelEstimate:
    walking_distance = distance_m * WALK_DISTANCE_FACTOR
    walking = max(2, math.ceil(walking_distance / WALK_METERS_PER_MINUTE))
    bus_distance = distance_m * BUS_DISTANCE_FACTOR
    bus = max(5, BUS_BOARDING_MINUTES + math.ceil(bus_distance / BUS_METERS_PER_MINUTE))
    return TravelEstimate(
        distance_meters=round(distance_m),
        walking_minutes=walking,
        bus_minutes=bus,
        source="heuristic",
    )


def recommend(estimate: TravelEstimate) -> Tuple[str, int]:
    """Short hops are walked; beyond that take whichever mode is faster (walk on a tie)."""
    if estimate.distance_meters <= WALK_PREFERRED_MAX_M:
        return "walk", estimate.walking_minutes
    if estimate.walking_minutes <= estimate.bus_minutes:
        return "walk", estimate.walking_minutes
    return "bus", estimate.bus_minutes


def _building_key(session: ClassSession) -> str:
    return f"{session.target_lat:.4f},{session.target_lng:.4f}"


def _fetch_distance_matrix(
    origin: Tuple[float, float],
    destination: Tuple[float, float],
    mode: str,
    api_key: str,
) -> Tuple[int, int]:
    """Return (distance_m, duration_s) for one mode. Raises on any API or network problem."""
    params = {
        "origins": f"{origin[0]},{origin[1]}",
        "destinations": f"{destination[0]},{destination[1]}",
        "mode": mode,
        "key": api_key,
    }
    with httpx.Client(timeout=DISTANCE_MATRIX_TIMEOUT_S) as client:
        response = client.get(DISTANCE_MATRIX_URL, params=params)
    response.raise_for_status()
    data = response.json()
    element = data["rows"][0]["elements"][0]
    if data.get("status") != "OK" or element.get("status") != "OK":
        raise ValueError("distance matrix returned no route")
    return int(element["distance"]["value"]), int(element["duration"]["value"])


def get_travel_estimate(
    db: Session,
    origin: ClassSession,
    destination: ClassSession,
    api_key: Optional[str] = None,
    now: Optional[datetime] = None,
) -> TravelEstimate:
    """Cached Google estimate when available, else the heuristic. Never raises on API failure."""
    cache_id = f"{_building_key(origin)}->{_building_key(destination)}"
    current = now or datetime.now(timezone.utc)

    if api_key:
        cached = db.get(TravelTimeCache, cache_id)
        if cached is not None and ensure_utc(cached.updated_at) >= current - CACHE_TTL:
            return TravelEstimate(
                distance_meters=int(cached.distance_meters),
                walking_minutes=cached.walking_minutes,
                bus_minutes=cached.bus_minutes,
                source=cached.source,
            )
        try:
            origin_point = (origin.target_lat, origin.target_lng)
            destination_point = (destination.target_lat, destination.target_lng)
            walk_m, walk_s = _fetch_distance_matrix(origin_point, destination_point, "walking", api_key)
            _, transit_s = _fetch_distance_matrix(origin_point, destination_point, "transit", api_key)
            estimate = TravelEstimate(
                distance_meters=walk_m,
                walking_minutes=max(1, math.ceil(walk_s / 60)),
                bus_minutes=max(1, math.ceil(transit_s / 60)),
                source="google_distance_matrix",
            )
        except (httpx.HTTPError, ValueError, KeyError, IndexError, TypeError):
            estimate = None  # fall back to the heuristic below
        if estimate is not None:
            if cached is None:
                cached = TravelTimeCache(id=cache_id)
                db.add(cached)
            cached.origin_name = origin.building_name
            cached.dest_name = destination.building_name
            cached.distance_meters = estimate.distance_meters
            cached.walking_minutes = estimate.walking_minutes
            cached.bus_minutes = estimate.bus_minutes
            cached.source = estimate.source
            cached.updated_at = current
            return estimate

    distance = calculate_distance(
        origin.target_lat, origin.target_lng, destination.target_lat, destination.target_lng
    )
    return heuristic_estimate(distance)


def build_commute_legs(
    db: Session,
    sessions: List[ClassSession],
    buffer_minutes: int,
    api_key: Optional[str] = None,
    now: Optional[datetime] = None,
) -> List[CommuteLegItem]:
    """
    Adjacent physical class pairs on one day whose gap is 0..60 minutes and whose buildings are
    at least SAME_BUILDING_RADIUS_M apart. Virtual or unlocated sessions are ignored.
    """
    physical = sorted(
        (session for session in sessions if not is_virtual_session(session)),
        key=lambda session: ensure_utc(session.start_time),
    )

    legs: List[CommuteLegItem] = []
    for previous, following in zip(physical, physical[1:]):
        if is_same_building(previous, following):
            continue
        gap_minutes = int(
            (ensure_utc(following.start_time) - ensure_utc(previous.end_time)).total_seconds() // 60
        )
        if gap_minutes < 0 or gap_minutes > MAX_GAP_MINUTES:
            continue

        estimate = get_travel_estimate(db, previous, following, api_key=api_key, now=now)
        mode, minutes = recommend(estimate)
        start = ensure_utc(following.start_time)
        legs.append(
            CommuteLegItem(
                from_class_id=previous.id,
                from_subject=previous.subject,
                from_building=previous.building_name,
                from_room=previous.room,
                from_end_time=ensure_utc(previous.end_time),
                to_class_id=following.id,
                to_subject=following.subject,
                to_building=following.building_name,
                to_room=following.room,
                to_start_time=start,
                to_lat=following.target_lat,
                to_lng=following.target_lng,
                gap_minutes=gap_minutes,
                distance_meters=estimate.distance_meters,
                walking_minutes=estimate.walking_minutes,
                bus_minutes=estimate.bus_minutes,
                recommended_mode=mode,
                recommended_minutes=minutes,
                buffer_minutes=buffer_minutes,
                leave_by_time=start - timedelta(minutes=minutes + buffer_minutes),
                tight_connection=minutes > gap_minutes,
                source=estimate.source,
            )
        )
    return legs
