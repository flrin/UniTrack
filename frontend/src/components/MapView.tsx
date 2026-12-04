import L, { type LatLngTuple } from 'leaflet'
import { useEffect } from 'react'
import { Circle, MapContainer, Marker, Popup, TileLayer, useMap } from 'react-leaflet'
import 'leaflet/dist/leaflet.css'

type MapViewProps = {
  targetLat: number
  targetLng: number
  userLat?: number | null
  userLng?: number | null
  buildingName?: string
  radius?: number
  isOverridden?: boolean
}

const userLocationIcon = L.divIcon({
  className: 'user-location-marker',
  html: '<span aria-hidden="true"></span>',
  iconSize: [20, 20],
  iconAnchor: [10, 10],
})

function MapCenterUpdater({
  targetLat,
  targetLng,
  userLat,
  userLng,
}: {
  targetLat: number
  targetLng: number
  userLat?: number | null
  userLng?: number | null
}) {
  const map = useMap()

  useEffect(() => {
    if (
      typeof userLat === 'number' &&
      Number.isFinite(userLat) &&
      typeof userLng === 'number' &&
      Number.isFinite(userLng) &&
      typeof map.fitBounds === 'function'
    ) {
      map.fitBounds(
        [
          [targetLat, targetLng],
          [userLat, userLng],
        ],
        { padding: [48, 48], maxZoom: 16 },
      )
      return
    }

    map.setView([targetLat, targetLng], 16)
  }, [map, targetLat, targetLng, userLat, userLng])

  return null
}

/**
 * Leaflet measures its container once, when the map is created. A map created inside a hidden
 * section measures 0×0 and then loads tiles only for that tiny area. Re-measure whenever the
 * container changes size, so the map fills in when its section is shown.
 */
function KeepSizeInSync() {
  const map = useMap()

  useEffect(() => {
    map.invalidateSize()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => map.invalidateSize())
    observer.observe(map.getContainer())
    return () => observer.disconnect()
  }, [map])

  return null
}

export default function MapView({
  targetLat,
  targetLng,
  userLat,
  userLng,
  buildingName,
  radius = 100,
  isOverridden = false,
}: MapViewProps) {
  const targetPosition: LatLngTuple = [targetLat, targetLng]
  const hasUserLocation =
    typeof userLat === 'number' &&
    Number.isFinite(userLat) &&
    typeof userLng === 'number' &&
    Number.isFinite(userLng)
  const userPosition: LatLngTuple | null = hasUserLocation
    ? [userLat, userLng]
    : null

  return (
    <div className="map-view">
      <MapContainer center={targetPosition} zoom={16} scrollWheelZoom={false}>
        <KeepSizeInSync />
        <MapCenterUpdater
          targetLat={targetLat}
          targetLng={targetLng}
          userLat={userLat}
          userLng={userLng}
        />
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />
        <Circle
          center={targetPosition}
          pathOptions={{ color: '#0284c7', fillColor: '#38bdf8', fillOpacity: 0.2 }}
          radius={radius}
        >
          <Popup>{buildingName ?? 'Class building'}</Popup>
        </Circle>
        {userPosition && (
          <Marker icon={userLocationIcon} position={userPosition}>
            <Popup>{isOverridden ? 'Overridden location' : 'Your current location'}</Popup>
          </Marker>
        )}
      </MapContainer>
    </div>
  )
}
