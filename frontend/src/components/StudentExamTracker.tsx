// Exams never touch the attendance heartbeat: this component must not import checkInService or geolocation.
import { useEffect, useMemo, useState } from 'react'
import { useNow } from '../hooks/useNow'
import { getStudentExams, listExamSubjects, pinRetake, unpinRetake } from '../services/examService'
import type { ExamFilter, StudentExamItem } from '../types/exam'
import {
  examBadgeTone,
  examTimingLabel,
  filterExams,
  formatExamWindow,
  formatNextExamPill,
  nextExamSoon,
  suggestSubjects,
} from '../utils/exams'
import './StudentExamTracker.css'

interface Props {
  /** Bump this to reload the exams, for example after a realtime event. */
  refreshKey?: number
}

const FILTERS: ReadonlyArray<{ value: ExamFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'exams', label: 'Exams & Colocvii' },
  { value: 'retakes', label: 'Pinned Retakes' },
]

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export function ExamCard({ exam, now }: { exam: StudentExamItem; now: number }) {
  const tone = examBadgeTone(exam.examType)
  const hasSplits = exam.seatSplits.length > 0
  return (
    <li className={`exam-card is-${tone}`}>
      <div className="exam-card-head">
        <span className={`exam-badge is-${tone}`}>{exam.examType}</span>
        {exam.isPinnedRetake && <span className="exam-pill is-pinned">Pinned</span>}
        <h3 className="exam-subject">{exam.subject}</h3>
      </div>
      <p className="exam-meta">{formatExamWindow(exam.startTime, exam.endTime)}</p>
      <p className="exam-countdown">{examTimingLabel(exam, now)}</p>
      <p className="exam-room">
        {exam.buildingName ? `${exam.buildingName} · ` : ''}
        {exam.primaryRoom}
      </p>
      {exam.resolvedRoomForMe ? (
        <p className="exam-your-room">
          Your room: <strong>{exam.resolvedRoomForMe}</strong>
        </p>
      ) : hasSplits ? (
        <p className="exam-hint">Check the table for your room.</p>
      ) : null}
      {hasSplits && (
        <details className="exam-splits">
          <summary>Seat splits</summary>
          <table>
            <thead>
              <tr>
                <th scope="col">Students</th>
                <th scope="col">Room</th>
              </tr>
            </thead>
            <tbody>
              {exam.seatSplits.map((split, index) => (
                <tr key={`${split.label}-${index}`}>
                  <td>{split.label}</td>
                  <td>{split.room}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
      {exam.seatSplitNote && <p className="exam-note">{exam.seatSplitNote}</p>}
    </li>
  )
}

interface DrawerProps {
  pinned: readonly string[]
  subjects: readonly string[]
  query: string
  busySubject: string | null
  error: string | null
  onQueryChange: (query: string) => void
  onPin: (subject: string) => void
  onUnpin: (subject: string) => void
}

export function PinnedRetakesDrawer({
  pinned,
  subjects,
  query,
  busySubject,
  error,
  onQueryChange,
  onPin,
  onUnpin,
}: DrawerProps) {
  const suggestions = suggestSubjects(subjects, pinned, query)
  return (
    <section className="exam-drawer" aria-label="Pinned retakes">
      <h3>Pinned retakes</h3>
      <p className="exam-hint">Pin a retake (restanță) from a previous year. It shows here without changing your group.</p>
      {pinned.length === 0 ? (
        <p className="exam-hint">Nothing pinned yet.</p>
      ) : (
        <ul className="exam-pin-list">
          {pinned.map((subject) => (
            <li key={subject}>
              <span>{subject}</span>
              <button
                className="link-button"
                disabled={busySubject === subject}
                onClick={() => onUnpin(subject)}
                type="button"
              >
                Unpin
              </button>
            </li>
          ))}
        </ul>
      )}
      <label className="exam-field">
        <span>Search a subject</span>
        <input
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder="e.g. Programare web"
          type="search"
          value={query}
        />
      </label>
      {suggestions.length > 0 ? (
        <ul className="exam-pin-list">
          {suggestions.map((subject) => (
            <li key={subject}>
              <span>{subject}</span>
              <button
                className="link-button"
                disabled={busySubject === subject}
                onClick={() => onPin(subject)}
                type="button"
              >
                Pin
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="exam-hint">{subjects.length === 0 ? 'Subjects are loading…' : 'No matching subjects.'}</p>
      )}
      {error && <p className="error-message" role="alert">{error}</p>}
    </section>
  )
}

export default function StudentExamTracker({ refreshKey = 0 }: Props) {
  const now = useNow()
  const [exams, setExams] = useState<StudentExamItem[]>([])
  const [pinned, setPinned] = useState<string[]>([])
  const [filter, setFilter] = useState<ExamFilter>('all')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [subjects, setSubjects] = useState<string[]>([])
  const [query, setQuery] = useState('')
  const [busySubject, setBusySubject] = useState<string | null>(null)
  const [drawerError, setDrawerError] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    getStudentExams({ signal: controller.signal })
      .then((response) => {
        setExams(response.exams)
        setPinned(response.pinnedRetakeSubjects)
        setError(null)
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setError(errorText(err))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [refreshKey])

  useEffect(() => {
    if (!drawerOpen) return
    const controller = new AbortController()
    listExamSubjects({ signal: controller.signal })
      .then(setSubjects)
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setDrawerError(errorText(err))
      })
    return () => controller.abort()
  }, [drawerOpen])

  const visible = useMemo(() => filterExams(exams, filter), [exams, filter])
  const soonest = useMemo(() => nextExamSoon(exams, now), [exams, now])

  const refreshExams = async () => {
    const response = await getStudentExams()
    setExams(response.exams)
    setPinned(response.pinnedRetakeSubjects)
  }

  const handlePin = async (subject: string) => {
    setBusySubject(subject)
    setDrawerError(null)
    try {
      setPinned(await pinRetake(subject))
      setQuery('')
      await refreshExams()
    } catch (err: unknown) {
      setDrawerError(errorText(err))
    } finally {
      setBusySubject(null)
    }
  }

  const handleUnpin = async (subject: string) => {
    setBusySubject(subject)
    setDrawerError(null)
    try {
      setPinned(await unpinRetake(subject))
      await refreshExams()
    } catch (err: unknown) {
      setDrawerError(errorText(err))
    } finally {
      setBusySubject(null)
    }
  }

  return (
    <div className="student-exams">
      {soonest && <p className="exam-pill is-soon" role="status">{formatNextExamPill(soonest, now)}</p>}
      <div className="exam-toolbar">
        <div className="exam-filter" role="group" aria-label="Filter exams">
          {FILTERS.map((option) => (
            <button
              aria-pressed={filter === option.value}
              className={`exam-filter-button${filter === option.value ? ' is-active' : ''}`}
              key={option.value}
              onClick={() => setFilter(option.value)}
              type="button"
            >
              {option.label}
            </button>
          ))}
        </div>
        <button
          aria-expanded={drawerOpen}
          className="secondary-button"
          onClick={() => setDrawerOpen((open) => !open)}
          type="button"
        >
          Manage pinned retakes
        </button>
      </div>
      {drawerOpen && (
        <PinnedRetakesDrawer
          busySubject={busySubject}
          error={drawerError}
          onPin={(subject) => void handlePin(subject)}
          onQueryChange={setQuery}
          onUnpin={(subject) => void handleUnpin(subject)}
          pinned={pinned}
          query={query}
          subjects={subjects}
        />
      )}
      {error && <p className="error-message" role="alert">{error}</p>}
      {loading && exams.length === 0 && !error && <p className="exam-hint">Loading exams…</p>}
      {!loading && !error && visible.length === 0 && <p className="exam-hint">No exams match this filter.</p>}
      <ul className="exam-list">
        {visible.map((exam) => (
          <ExamCard exam={exam} key={exam.id} now={now} />
        ))}
      </ul>
    </div>
  )
}
