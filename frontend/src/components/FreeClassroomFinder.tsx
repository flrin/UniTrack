import { useEffect, useState } from 'react'
import { GeolocationError, getCurrentPosition, type GeoPoint } from '../services/geolocationService'
import { getFreeRooms } from '../services/roomService'
import type { FreeRoomItem, FreeRoomsSortBy } from '../types/rooms'
import {
  ALL_BUILDINGS,
  buildBuildingPills,
  filterByBuilding,
  formatDistance,
  formatNextClassNote,
} from '../utils/rooms'
import './FreeClassroomFinder.css'

const REFRESH_MS = 60_000

interface FreeRoomsViewProps {
  rooms: readonly FreeRoomItem[]
  selectedBuilding: string
  includeSoon: boolean
  sortBy: FreeRoomsSortBy
  notice?: string | null
  onSelectBuilding: (building: string) => void
  onToggleSoon: (includeSoon: boolean) => void
  onSortBy: (sortBy: FreeRoomsSortBy) => void
}

/** Presentational list: building pills, controls, and room rows. Data comes from the container. */
export function FreeRoomsView({
  rooms,
  selectedBuilding,
  includeSoon,
  sortBy,
  notice,
  onSelectBuilding,
  onToggleSoon,
  onSortBy,
}: FreeRoomsViewProps) {
  const buildings = buildBuildingPills(rooms)
  const visible = filterByBuilding(rooms, selectedBuilding)

  return (
    <div className="free-rooms">
      <div className="free-rooms-pills" role="group" aria-label="Building">
        {[ALL_BUILDINGS, ...buildings].map((building) => (
          <button
            aria-pressed={building === selectedBuilding}
            className={`free-rooms-pill${building === selectedBuilding ? ' is-active' : ''}`}
            key={building}
            onClick={() => onSelectBuilding(building)}
            type="button"
          >
            {building}
          </button>
        ))}
      </div>

      <div className="free-rooms-controls">
        <label className="free-rooms-toggle">
          <input
            checked={includeSoon}
            onChange={(event) => onToggleSoon(event.target.checked)}
            type="checkbox"
          />
          <span>Show freeing within 15 min</span>
        </label>
        <div className="free-rooms-sort" role="group" aria-label="Sort">
          <button
            aria-pressed={sortBy === 'duration'}
            className={`free-rooms-pill${sortBy === 'duration' ? ' is-active' : ''}`}
            onClick={() => onSortBy('duration')}
            type="button"
          >
            Longest free window
          </button>
          <button
            aria-pressed={sortBy === 'distance'}
            className={`free-rooms-pill${sortBy === 'distance' ? ' is-active' : ''}`}
            onClick={() => onSortBy('distance')}
            type="button"
          >
            Nearest to me
          </button>
        </div>
      </div>

      {notice && <p className="free-rooms-notice">{notice}</p>}

      {visible.length === 0 ? (
        <p className="schedule-empty">No free rooms right now.</p>
      ) : (
        <ul className="free-rooms-list">
          {visible.map((item) => {
            const distance = formatDistance(item.distance_meters)
            const nextNote = formatNextClassNote(item)
            const isSoon = item.status === 'free_soon'
            return (
              <li className={`free-room-row ${isSoon ? 'is-soon' : 'is-free'}`} key={item.room_code}>
                <div className="free-room-main">
                  <span className="free-room-code">{item.room_code}</span>
                  <span className="free-room-place">
                    {distance ? `${distance} · ` : ''}
                    {item.building_group}
                  </span>
                </div>
                <div className="free-room-status">
                  <span className={`free-room-badge ${isSoon ? 'free-room-badge--soon' : 'free-room-badge--free'}`}>
                    {item.status_label}
                  </span>
                  {nextNote && <span className="free-room-next">{nextNote}</span>}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

/** Free classrooms from UBB's room timetables, refreshed every minute. */
export default function FreeClassroomFinder() {
  const [rooms, setRooms] = useState<FreeRoomItem[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [selectedBuilding, setSelectedBuilding] = useState<string>(ALL_BUILDINGS)
  const [includeSoon, setIncludeSoon] = useState(false)
  const [sortBy, setSortBy] = useState<FreeRoomsSortBy>('duration')
  const [position, setPosition] = useState<GeoPoint | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const lat = position?.lat
  const lng = position?.lng

  useEffect(() => {
    const controller = new AbortController()

    const load = () => {
      getFreeRooms(
        { includeSoon, sortBy, lat, lng },
        { signal: controller.signal },
      )
        .then((items) => {
          if (controller.signal.aborted) return
          setRooms(items)
          setError(null)
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted) return
          setError(err instanceof Error ? err.message : String(err))
        })
    }

    load()
    const timer = window.setInterval(load, REFRESH_MS)

    return () => {
      controller.abort()
      window.clearInterval(timer)
    }
  }, [includeSoon, sortBy, lat, lng])

  const handleSortBy = async (next: FreeRoomsSortBy) => {
    setNotice(null)
    if (next === 'distance' && !position) {
      try {
        setPosition(await getCurrentPosition())
      } catch (err) {
        setNotice(
          err instanceof GeolocationError
            ? err.message
            : 'Could not read your location.',
        )
        return
      }
    }
    setSortBy(next)
  }

  return (
    <section className="dashboard-card free-rooms-card" style={{ marginTop: 24 }}>
      <h2>Free classrooms</h2>
      <p className="intro">
        Rooms with no class on the timetable right now. Based on UBB&apos;s room timetables.
      </p>
      {error && (
        <p className="error-message" role="alert">
          {error}
        </p>
      )}
      {rooms === null && !error && <p className="schedule-empty">Loading free classrooms…</p>}
      {rooms !== null && (
        <FreeRoomsView
          includeSoon={includeSoon}
          notice={notice}
          onSelectBuilding={setSelectedBuilding}
          onSortBy={handleSortBy}
          onToggleSoon={setIncludeSoon}
          rooms={rooms}
          selectedBuilding={selectedBuilding}
          sortBy={sortBy}
        />
      )}
    </section>
  )
}
