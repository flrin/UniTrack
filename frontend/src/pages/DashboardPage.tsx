import { useEffect, useMemo, useState } from 'react'
import AppHeader from '../components/AppHeader'
import BroadcastFeed from '../components/BroadcastFeed'
import ClassDetailDrawer from '../components/ClassDetailDrawer'
import CommuteAlertCard from '../components/CommuteAlertCard'
import FacultyNewsFeed from '../components/FacultyNewsFeed'
import FreeClassroomFinder from '../components/FreeClassroomFinder'
import LocationOverridePanel from '../components/LocationOverridePanel'
import MapView from '../components/MapView'
import NotificationPermissionBar from '../components/NotificationPermissionBar'
import ResourceLibraryPanel from '../components/ResourceLibraryPanel'
import ScheduleList from '../components/ScheduleList'
import StudentActivityScores from '../components/StudentActivityScores'
import StudentLabProgress from '../components/StudentLabProgress'
import StudentLabQueuePanel from '../components/StudentLabQueuePanel'
import ElectiveReviewsPanel from '../components/ElectiveReviewsPanel'
import StudentExamTracker from '../components/StudentExamTracker'
import OfficeHoursBookingPanel from '../components/OfficeHoursBookingPanel'
import CalendarSubscriptionCard from '../components/CalendarSubscriptionCard'
import QAWallPanel from '../components/QAWallPanel'
import StudentPollPanel from '../components/StudentPollPanel'
import ToastBanner from '../components/ToastBanner'
import SectionLayout from '../components/SectionLayout'
import WarningBanner from '../components/WarningBanner'
import { useAttendanceHeartbeat } from '../hooks/useAttendanceHeartbeat'
import { useNow } from '../hooks/useNow'
import { useWebSocket } from '../hooks/useWebSocket'
import { isNativeApp } from '../platform/native'
import { getStudentBroadcasts, parseBroadcastItem } from '../services/broadcastService'
import { parseBonusAwardedEvent } from '../services/bonusPointService'
import { parseDeferredTicketId, parseQueueCalledEvent } from '../services/labQueueService'
import { parsePollOpenedEvent } from '../services/pollService'
import { GeolocationError, type GeoPoint } from '../services/geolocationService'
import { sendBrowserNotification } from '../services/notificationService'
import { getStudentSchedule } from '../services/studentService'
import type { BroadcastItem, RealtimeEnvelope } from '../types/broadcast'
import type { ScheduleItem, StudentConfig } from '../types/student'
import { getActiveClasses, getRelevantClass } from '../utils/classTime'
import { broadcastTitle } from '../utils/broadcasts'
import { bonusToastMessage } from '../utils/bonusPoints'
import { calledNotification, deferredToastMessage, isLabClassType } from '../utils/labQueue'
import { pollOpenedToast } from '../utils/polls'
import { uniqueSubjects } from '../utils/resources'
import type { NavCategory } from '../utils/sectionNav'
import {
  buildBuildingPresets,
  findMatchingBuildingPreset,
  generateRandomClujLocation,
  type LocationOverrideState,
} from '../utils/locationOverride'

/** Shown in place of a panel that needs a running class. */
function NoActiveClassCard({ title, text }: { title: string; text: string }) {
  return (
    <section className="dashboard-card">
      <h2>{title}</h2>
      <p className="schedule-empty">{text}</p>
    </section>
  )
}

export default function DashboardPage({
  config,
  onEditConfig,
  onLogout,
}: {
  config: StudentConfig
  onEditConfig: () => void
  onLogout: () => void
}) {
  const [schedule, setSchedule] = useState<ScheduleItem[]>([])
  const [isLoadingSchedule, setIsLoadingSchedule] = useState(true)
  const [scheduleError, setScheduleError] = useState<Error | null>(null)
  const [broadcasts, setBroadcasts] = useState<BroadcastItem[]>([])
  const [refreshKey, setRefreshKey] = useState(0)
  const [toastMessage, setToastMessage] = useState<string | null>(null)
  const [detailsItem, setDetailsItem] = useState<ScheduleItem | null>(null)
  const [activityKey, setActivityKey] = useState(0)
  const [queueKey, setQueueKey] = useState(0)
  const [pollKey, setPollKey] = useState(0)
  const [overrideState, setOverrideState] = useState<LocationOverrideState>({
    mode: 'gps',
  })
  const now = useNow()

  // A new broadcast shows a toast and a browser notification. Either broadcast event refetches the data.
  const handleRealtime = (event: RealtimeEnvelope) => {
    if (event.type === 'bonus.awarded') {
      const award = parseBonusAwardedEvent(event.payload)
      if (award) setToastMessage(bonusToastMessage(award))
      setActivityKey((prev) => prev + 1)
      return
    }
    if (event.type === 'queue.called') {
      // The student's own turn: a toast, a browser notification, and a fresh queue view.
      const called = parseQueueCalledEvent(event.payload)
      if (called) {
        const alert = calledNotification(called)
        setToastMessage(alert.title)
        sendBrowserNotification(alert.title, { body: alert.body, tag: `queue-${called.ticketId}` })
      }
      setQueueKey((prev) => prev + 1)
      return
    }
    if (event.type === 'queue.updated') {
      // Only the student sent to the back gets this on the user socket; everyone else follows the lab socket.
      if (parseDeferredTicketId(event.payload)) setToastMessage(deferredToastMessage())
      setQueueKey((prev) => prev + 1)
      return
    }
    if (event.type === 'poll.opened') {
      // A poll or quiz opened in one of the student's checked-in classes: a toast, a browser notification, and a fresh poll view.
      const opened = parsePollOpenedEvent(event.payload)
      if (opened) {
        const alert = pollOpenedToast(opened)
        setToastMessage(alert.title)
        sendBrowserNotification(alert.title, { body: alert.body, tag: `poll-${opened.pollId}` })
      }
      setPollKey((prev) => prev + 1)
      return
    }
    if (event.type === 'broadcast.deleted') {
      setRefreshKey((prev) => prev + 1)
      return
    }
    if (event.type !== 'broadcast.created') return
    const item = parseBroadcastItem(event.payload)
    if (!item) return
    const title = broadcastTitle(item)
    setToastMessage(title)
    sendBrowserNotification(title, { body: item.message, tag: `broadcast-${item.id}` })
    setRefreshKey((prev) => prev + 1)
  }
  useWebSocket('/ws/user', handleRealtime)

  const buildingPresets = useMemo(
    () => buildBuildingPresets(schedule),
    [schedule],
  )

  const locationOverride = useMemo<GeoPoint | null>(() => {
    if (overrideState.mode === 'gps') return null
    if (overrideState.mode === 'random-cluj') return overrideState.point
    const preset =
      buildingPresets.find((item) => item.id === overrideState.buildingId) ??
      buildingPresets[0]
    return preset ? { lat: preset.lat, lng: preset.lng } : null
  }, [overrideState, buildingPresets])

  // Cancelled classes take no attendance check-ins, so the heartbeat skips them.
  const activeSchedule = useMemo(() => schedule.filter((item) => !item.is_cancelled), [schedule])

  const {
    statuses,
    location,
    lastCheckIns,
    error: heartbeatError,
  } = useAttendanceHeartbeat(activeSchedule, { locationOverride })
  const optionalsKey = JSON.stringify(config.optionals)

  useEffect(() => {
    const controller = new AbortController()

    getStudentSchedule({ signal: controller.signal })
      .then((items) => {
        if (controller.signal.aborted) return
        setSchedule(items)
        setScheduleError(null)
        setIsLoadingSchedule(false)
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        setSchedule([])
        setScheduleError(err instanceof Error ? err : new Error(String(err)))
        setIsLoadingSchedule(false)
      })

    return () => {
      controller.abort()
    }
  }, [config.group, optionalsKey, refreshKey])

  useEffect(() => {
    const controller = new AbortController()

    getStudentBroadcasts({ signal: controller.signal })
      .then((items) => {
        if (!controller.signal.aborted) setBroadcasts(items)
      })
      .catch(() => {
        // Announcements are optional; keep the last list that loaded.
      })

    return () => {
      controller.abort()
    }
  }, [config.group, optionalsKey, refreshKey])

  // Show the status the heartbeat last got back from the backend.
  const scheduleWithStatus = useMemo(
    () => schedule.map((item) => ({ ...item, status: statuses[item.class_id] ?? item.status })),
    [schedule, statuses],
  )

  // Cancelled classes are not "current" or "next" for the map, the override panel, or the location check.
  const liveItems = useMemo(
    () => scheduleWithStatus.filter((item) => !item.is_cancelled),
    [scheduleWithStatus],
  )

  const relevantClass = useMemo(
    () => getRelevantClass(liveItems, now),
    [liveItems, now],
  )

  const hasActiveClass = useMemo(
    () => getActiveClasses(liveItems, now).length > 0,
    [liveItems, now],
  )

  // The class running now is where a live poll or quiz is answered.
  const activePollClass = useMemo(
    () => getActiveClasses(liveItems, now)[0] ?? null,
    [liveItems, now],
  )

  // Labs running now from the student's own schedule. The queue panel adds visiting labs itself.
  const activeHomeLabs = useMemo(
    () => getActiveClasses(liveItems, now).filter((item) => isLabClassType(item.class_type)),
    [liveItems, now],
  )

  const relevantLastCheckIn = relevantClass
    ? (lastCheckIns[relevantClass.class_id] ?? null)
    : null

  const visibleHeartbeatError =
    locationOverride && heartbeatError instanceof GeolocationError
      ? null
      : heartbeatError

  const defaultBuildingId =
    (relevantClass
      ? findMatchingBuildingPreset(buildingPresets, {
          lat: relevantClass.target_lat,
          lng: relevantClass.target_lng,
        })?.id
      : undefined) ??
    buildingPresets[0]?.id ??
    ''

  const selectedBuildingId =
    overrideState.mode === 'building'
      ? overrideState.buildingId
      : defaultBuildingId

  const handleSelectGps = () => {
    setOverrideState({ mode: 'gps' })
  }

  const handleSelectBuilding = (buildingId: string) => {
    setOverrideState({ mode: 'building', buildingId })
  }

  const handleRandomCluj = () => {
    const avoidPoints: GeoPoint[] = buildingPresets.map((item) => ({
      lat: item.lat,
      lng: item.lng,
    }))
    if (relevantClass) {
      avoidPoints.push({
        lat: relevantClass.target_lat,
        lng: relevantClass.target_lng,
      })
    }
    setOverrideState({
      mode: 'random-cluj',
      point: generateRandomClujLocation(avoidPoints),
    })
  }

  const categories: NavCategory[] = [
    {
      id: 'today',
      label: 'Today',
      sections: [
        {
          id: 'today-classes',
          label: "Today's classes",
          content: (
            <section className="dashboard-card">
              <h2>Today&apos;s classes</h2>
              <p className="intro">
                Attendance is tracked automatically from your location while a class is running.
                There is nothing to press.
              </p>
              {scheduleError && (
                <p className="error-message" role="alert">
                  {scheduleError.message}
                </p>
              )}
              {visibleHeartbeatError && (
                <p className="error-message" role="alert">
                  {visibleHeartbeatError.message}
                </p>
              )}
              {isLoadingSchedule ? (
                <p className="schedule-empty">Loading your schedule…</p>
              ) : (
                !scheduleError && <ScheduleList items={scheduleWithStatus} onOpenDetails={setDetailsItem} />
              )}
              <BroadcastFeed items={broadcasts} />
              {config.optionals.length > 0 && (
                <div className="selected-courses">
                  <strong>Selected electives</strong>
                  <p>{config.optionals.join(', ')}</p>
                </div>
              )}
            </section>
          ),
        },
        {
          id: 'class-building',
          label: 'Class building',
          content: (
            <section className="dashboard-card map-card">
              <h2>Class building</h2>
              <p className="intro">
                {relevantClass
                  ? `${relevantClass.subject} — ${relevantClass.building_name}`
                  : 'Your location compared with the building for your active or upcoming class.'}
              </p>
              {relevantClass ? (
                <>
                  <MapView
                    buildingName={relevantClass.building_name}
                    isOverridden={locationOverride !== null}
                    targetLat={relevantClass.target_lat}
                    targetLng={relevantClass.target_lng}
                    userLat={location?.lat}
                    userLng={location?.lng}
                  />
                  {!location && (
                    <p className="schedule-empty">
                      Waiting for your GPS fix during an active class window.
                    </p>
                  )}
                </>
              ) : (
                <p className="schedule-empty">
                  {scheduleError
                    ? 'Schedule unavailable.'
                    : isLoadingSchedule
                      ? 'Loading class building coordinates…'
                      : 'No scheduled class building to display.'}
                </p>
              )}
            </section>
          ),
        },
        {
          id: 'commute',
          label: 'Commute alert',
          content: <CommuteAlertCard />,
        },
      ],
    },
    {
      id: 'class',
      label: 'Class',
      sections: [
        {
          id: 'lab-queue',
          label: 'Lab demo queue',
          content: (
            <section className="dashboard-card">
              <h2>Lab demo queue</h2>
              <StudentLabQueuePanel homeLabs={activeHomeLabs} refreshKey={queueKey} />
            </section>
          ),
        },
        {
          id: 'live-poll',
          label: 'Live poll or quiz',
          content: activePollClass ? (
            <section className="dashboard-card">
              <h2>Live poll or quiz</h2>
              <StudentPollPanel classId={activePollClass.class_id} refreshKey={pollKey} />
            </section>
          ) : (
            <NoActiveClassCard
              title="Live poll or quiz"
              text="Polls and quizzes appear here while one of your classes is running."
            />
          ),
        },
        {
          id: 'anonymous-qa',
          label: 'Anonymous Q&A',
          content: activePollClass ? (
            <section className="dashboard-card">
              <h2>Anonymous Q&amp;A</h2>
              <QAWallPanel
                classId={activePollClass.class_id}
                isStudentPresent={activePollClass.status === 'Present'}
                role="student"
                subject={activePollClass.subject}
              />
            </section>
          ) : (
            <NoActiveClassCard
              title="Anonymous Q&A"
              text="Questions open here while one of your classes is running."
            />
          ),
        },
      ],
    },
    {
      id: 'progress',
      label: 'Progress',
      sections: [
        {
          id: 'subject-scores',
          label: 'Subject activity & scores',
          content: (
            <section className="dashboard-card">
              <h2>Subject activity &amp; scores</h2>
              <p className="intro">Bonus points from in-class activity, counted per subject.</p>
              <StudentActivityScores refreshKey={activityKey} />
              <StudentLabProgress refreshKey={activityKey} />
            </section>
          ),
        },
        {
          id: 'elective-reviews',
          label: 'Elective reviews',
          content: (
            <section className="dashboard-card">
              <h2>Elective reviews</h2>
              <ElectiveReviewsPanel />
            </section>
          ),
        },
        {
          id: 'exams',
          label: 'Exams & retakes',
          content: (
            <section className="dashboard-card">
              <h2>Exams &amp; retakes</h2>
              <StudentExamTracker />
            </section>
          ),
        },
      ],
    },
    {
      id: 'campus',
      label: 'Campus',
      sections: [
        {
          id: 'office-hours',
          label: 'Office hours',
          content: (
            <section className="dashboard-card">
              <h2>Office hours</h2>
              <OfficeHoursBookingPanel />
            </section>
          ),
        },
        {
          id: 'free-rooms',
          label: 'Free classrooms',
          content: <FreeClassroomFinder />,
        },
        {
          id: 'faculty-news',
          label: 'Faculty news',
          content: <FacultyNewsFeed />,
        },
        {
          id: 'resources',
          label: 'Resource library',
          content: <ResourceLibraryPanel role="student" subjects={uniqueSubjects(schedule)} />,
        },
      ],
    },
    {
      id: 'account',
      label: 'Account',
      sections: [
        {
          id: 'calendar-sync',
          label: 'Calendar sync',
          content: (
            <section className="dashboard-card">
              <h2>Calendar sync</h2>
              <CalendarSubscriptionCard role="student" />
            </section>
          ),
        },
        // The native apps always report device GPS, so the override tab is web-only.
        ...(isNativeApp() ? [] : [{
          id: 'location-override',
          label: 'Location override',
          content: (
            <LocationOverridePanel
              buildingPresets={buildingPresets}
              effectiveLocation={location}
              hasActiveClass={hasActiveClass}
              lastCheckIn={relevantLastCheckIn}
              mode={overrideState.mode}
              onRandomCluj={handleRandomCluj}
              onSelectBuilding={handleSelectBuilding}
              onSelectGps={handleSelectGps}
              relevantClass={relevantClass}
              selectedBuildingId={selectedBuildingId}
            />
          ),
        }]),
      ],
    },
  ]

  return (
    <main className="dashboard-page">
      <AppHeader group={config.group} onEditConfig={onEditConfig} onLogout={onLogout} />
      <WarningBanner />
      {toastMessage && (
        <ToastBanner message={toastMessage} onDismiss={() => setToastMessage(null)} />
      )}
      <NotificationPermissionBar />
      <SectionLayout categories={categories} />
      {detailsItem && (
        <ClassDetailDrawer
          classId={detailsItem.class_id}
          onClose={() => setDetailsItem(null)}
          role="student"
          subtitle={`${detailsItem.time} · ${detailsItem.building_name}`}
          title={detailsItem.subject}
        />
      )}
    </main>
  )
}
