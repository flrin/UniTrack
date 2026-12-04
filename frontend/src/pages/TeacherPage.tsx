import { useEffect, useState } from 'react'
import ClassSelector from '../components/ClassSelector'
import StudentRoster from '../components/StudentRoster'
import TeacherBroadcastPanel from '../components/TeacherBroadcastPanel'
import ClassDetailDrawer from '../components/ClassDetailDrawer'
import ResourceLibraryPanel from '../components/ResourceLibraryPanel'
import LabMatrixGrid from '../components/LabMatrixGrid'
import TeacherLabQueuePanel from '../components/TeacherLabQueuePanel'
import TeacherPollPanel from '../components/TeacherPollPanel'
import QAWallPanel from '../components/QAWallPanel'
import ElectiveVerifyPanel from '../components/ElectiveVerifyPanel'
import TeacherExamManager from '../components/TeacherExamManager'
import TeacherOfficeHoursPanel from '../components/TeacherOfficeHoursPanel'
import CalendarSubscriptionCard from '../components/CalendarSubscriptionCard'
import TeacherActivitySummary from '../components/TeacherActivitySummary'
import FacultyNewsFeed from '../components/FacultyNewsFeed'
import FreeClassroomFinder from '../components/FreeClassroomFinder'
import TeacherTeamsPanel from '../components/TeacherTeamsPanel'
import TeamsChannelBadge from '../components/TeamsChannelBadge'
import SectionLayout from '../components/SectionLayout'
import { useRosterPolling } from '../hooks/useRosterPolling'
import { clearAuthToken, getAuthToken, saveAuthToken } from '../services/apiClient'
import { getTeacherClasses, overrideAttendance } from '../services/teacherService'
import type { TeacherClass } from '../types/teacher'
import { findCurrentClass } from '../utils/scheduleTime'
import { matrixScopesFromClasses } from '../utils/labMatrix'
import { isLabClassType } from '../utils/labQueue'
import { uniqueSubjects } from '../utils/resources'
import { todayTeacherClasses } from '../utils/teacherSchedule'
import type { NavCategory } from '../utils/sectionNav'

interface Props {
  onLogout: () => void
  onSwitchToStudent?: () => void
}

function findInitialClassId(items: TeacherClass[]): string {
  const current = findCurrentClass(items)
  return current ? current.id : items[0]?.id || ''
}

/** Shown in a panel that needs a selected class, or that applies only to some classes. */
function NoteCard({ title, text }: { title: string; text: string }) {
  return (
    <section className="dashboard-card">
      <h2>{title}</h2>
      <p className="intro">{text}</p>
    </section>
  )
}

export default function TeacherPage({ onLogout, onSwitchToStudent }: Props) {
  const [classes, setClasses] = useState<TeacherClass[]>([])
  const [selectedId, setSelectedId] = useState<string>('')
  const [isLoading, setIsLoading] = useState<boolean>(true)
  const [error, setError] = useState<string | null>(null)
  const [tokenInput, setTokenInput] = useState<string>(() => getAuthToken() ?? '')
  const [fetchTrigger, setFetchTrigger] = useState<number>(0)
  const [materialsOpen, setMaterialsOpen] = useState<boolean>(false)
  const [activityKey, setActivityKey] = useState<number>(0)
  // Bumped on connect so child panels mount again and read the new token.
  const [authVersion, setAuthVersion] = useState<number>(0)

  useEffect(() => {
    let active = true

    async function load() {
      try {
        setIsLoading(true)
        setError(null)
        const loadedClasses = await getTeacherClasses()
        if (!active) return
        setClasses(loadedClasses)
        const loadedToday = todayTeacherClasses(loadedClasses)
        if (loadedToday.length > 0) {
          setSelectedId((prev) =>
            prev && loadedToday.some((c) => c.id === prev)
              ? prev
              : findInitialClassId(loadedToday),
          )
        }
      } catch (err) {
        if (!active) return
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        if (active) {
          setIsLoading(false)
        }
      }
    }

    load()

    return () => {
      active = false
    }
  }, [fetchTrigger])

  const todayClasses = todayTeacherClasses(classes)
  const selected = todayClasses.find((item) => item.id === selectedId)
  const students = useRosterPolling(selected ? selected.id : null)

  const handleOverride = async (studentId: string) => {
    if (!selected) return
    try {
      await overrideAttendance(selected.id, studentId)
      await students.refresh()
    } catch (err) {
      console.error('Failed to override attendance:', err)
    }
  }

  const handleLogout = () => {
    clearAuthToken()
    onLogout()
  }

  // A points change reloads the roster and the subject totals.
  const handleActivityChanged = () => {
    void students.refresh()
    setActivityKey((prev) => prev + 1)
  }

  const handleConnectTeacher = async (tokenToUse: string) => {
    const trimmed = tokenToUse.trim()
    if (!trimmed) return
    // Check the ID before saving it, so a student's ID is never stored as the teacher token.
    try {
      await getTeacherClasses(trimmed)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      return
    }
    saveAuthToken(trimmed)
    setTokenInput(trimmed)
    setError(null)
    setAuthVersion((prev) => prev + 1)
    setFetchTrigger((prev) => prev + 1)
  }

  const isCourse =
    selected?.class_type?.toLowerCase() === 'curs' ||
    selected?.class_type?.toLowerCase() === 'course' ||
    selected?.class_type?.toLowerCase() === 'lecture'
  const selectedGroupLabel =
    selected && (isCourse || /^[A-Za-z]+\d+$/i.test(selected.group.trim()))
      ? selected.group
      : selected ? `Group ${selected.group}` : ''

  const categories: NavCategory[] = [
    {
      id: 'class',
      label: 'Class',
      sections: [
        {
          id: 'roster',
          label: 'Roster',
          content: selected ? (
            <section className="dashboard-card">
              <h2>{selected.subject}</h2>
              <p className="intro">
                {selected.time} · {selectedGroupLabel}
              </p>
              {selected.teams && <TeamsChannelBadge teams={selected.teams} />}
              <button className="materials-button" onClick={() => setMaterialsOpen(true)} type="button">
                Materials
              </button>
              <StudentRoster
                classId={selected.id}
                onChanged={handleActivityChanged}
                onOverride={handleOverride}
                students={students}
              />
            </section>
          ) : (
            <NoteCard title="Roster" text="Select a class in the schedule first." />
          ),
        },
        {
          id: 'lab-queue',
          label: 'Lab queue',
          content: !selected ? (
            <NoteCard title="Lab queue" text="Select a class in the schedule first." />
          ) : isLabClassType(selected.class_type) ? (
            <TeacherLabQueuePanel classId={selected.id} group={selected.group} subject={selected.subject} />
          ) : (
            <NoteCard title="Lab queue" text="The lab queue applies to lab classes." />
          ),
        },
        {
          id: 'live-poll',
          label: 'Live poll or quiz',
          content: selected ? (
            <TeacherPollPanel classId={selected.id} classType={selected.class_type ?? null} />
          ) : (
            <NoteCard title="Live poll or quiz" text="Select a class in the schedule first." />
          ),
        },
        {
          id: 'anonymous-qa',
          label: 'Anonymous Q&A',
          content: selected ? (
            <QAWallPanel classId={selected.id} role="teacher" subject={selected.subject} />
          ) : (
            <NoteCard title="Anonymous Q&A" text="Select a class in the schedule first." />
          ),
        },
        // Listed only for elective classes, as the verify panel only applies to them.
        ...(selected?.is_optional
          ? [
              {
                id: 'elective-verify',
                label: 'Electives verify',
                content: <ElectiveVerifyPanel students={students} subject={selected.subject} />,
              },
            ]
          : []),
      ],
    },
    {
      id: 'messages',
      label: 'Messages',
      sections: [
        {
          id: 'broadcasts',
          label: 'Broadcasts',
          content: selected ? (
            <TeacherBroadcastPanel
              onChanged={() => setFetchTrigger((prev) => prev + 1)}
              selected={selected}
            />
          ) : (
            <NoteCard title="Broadcasts" text="Select a class in the schedule first." />
          ),
        },
        {
          id: 'teams',
          label: 'Teams channel',
          content: selected ? (
            <TeacherTeamsPanel
              onChanged={() => setFetchTrigger((prev) => prev + 1)}
              selected={selected}
            />
          ) : (
            <NoteCard title="Teams channel" text="Select a class in the schedule first." />
          ),
        },
      ],
    },
    {
      id: 'exams-offices',
      label: 'Exams & offices',
      sections: [
        {
          id: 'teacher-exams',
          label: 'Exams & retakes',
          content: (
            <section className="dashboard-card">
              <h2>Exams &amp; retakes</h2>
              <TeacherExamManager subjects={uniqueSubjects(classes)} />
            </section>
          ),
        },
        {
          id: 'teacher-office-hours',
          label: 'Office hours',
          content: (
            <section className="dashboard-card">
              <h2>Office hours</h2>
              <TeacherOfficeHoursPanel />
            </section>
          ),
        },
      ],
    },
    {
      id: 'activity',
      label: 'Activity',
      sections: [
        {
          id: 'activity-summary',
          label: 'Activity summary',
          content: <TeacherActivitySummary refreshKey={activityKey} subjects={uniqueSubjects(classes)} />,
        },
        {
          id: 'lab-matrix',
          label: 'Lab matrix',
          content: (
            <LabMatrixGrid
              onChanged={handleActivityChanged}
              refreshKey={activityKey}
              scopes={matrixScopesFromClasses(classes)}
            />
          ),
        },
      ],
    },
    {
      id: 'campus',
      label: 'Campus',
      sections: [
        {
          id: 'resources',
          label: 'Resource library',
          content: <ResourceLibraryPanel role="teacher" subjects={uniqueSubjects(classes)} />,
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
              <CalendarSubscriptionCard role="teacher" />
            </section>
          ),
        },
      ],
    },
  ]

  return (
    <main className="dashboard-page" key={authVersion}>
      <header className="dashboard-header">
        <div>
          <div className="eyebrow">UniTrack</div>
          <h1>Today's classes</h1>
          <p>Select the class you are teaching now.</p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          {onSwitchToStudent && (
            <button className="secondary-button" onClick={onSwitchToStudent} type="button">
              ← Student View
            </button>
          )}
          <button className="secondary-button" onClick={handleLogout} type="button">
            Logout
          </button>
        </div>
      </header>

      {(!getAuthToken() || error) && (
        <section className="dashboard-card" style={{ marginBottom: 24 }}>
          <h2>Teacher Authentication</h2>
          <p className="intro">
            Enter your Teacher UUID token to load your classes and view the live student roster.
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void handleConnectTeacher(tokenInput)
            }}
            style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 12 }}
          >
            <input
              type="text"
              placeholder="Enter your teacher ID token"
              value={tokenInput}
              onChange={(e) => {
                setTokenInput(e.target.value)
                if (error) setError(null)
              }}
              style={{
                padding: '10px 14px',
                borderRadius: 8,
                border: '1px solid #cbd5e1',
                fontSize: 14,
              }}
            />
            <button
              type="submit"
              disabled={!tokenInput.trim()}
              style={{
                background: tokenInput.trim() ? '#0ea5e9' : '#94a3b8',
                color: '#fff',
                border: 'none',
                borderRadius: 8,
                padding: '10px 16px',
                fontWeight: 600,
                cursor: tokenInput.trim() ? 'pointer' : 'not-allowed',
                alignSelf: 'flex-start',
              }}
            >
              Connect as Teacher
            </button>
          </form>
        </section>
      )}

      <section className="dashboard-card">
        <h2>Schedule</h2>
        {isLoading && <p className="intro">Loading classes...</p>}
        {error && (
          <p className="intro" style={{ color: '#be123c' }}>
            {error}
          </p>
        )}
        {!isLoading && !error && todayClasses.length === 0 && (
          <p className="intro">No classes scheduled for today.</p>
        )}
        {!isLoading && !error && todayClasses.length > 0 && (
          <ClassSelector classes={todayClasses} selectedId={selectedId} onSelect={setSelectedId} />
        )}
      </section>

      <SectionLayout categories={categories} />
      {materialsOpen && selected && (
        <ClassDetailDrawer
          classId={selected.id}
          onClose={() => setMaterialsOpen(false)}
          role="teacher"
          subtitle={selected.time}
          title={selected.subject}
        />
      )}
    </main>
  )
}
