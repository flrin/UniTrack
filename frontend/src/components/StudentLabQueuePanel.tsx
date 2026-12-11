import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useWebSocket } from '../hooks/useWebSocket'
import { getCurrentPosition } from '../services/geolocationService'
import { getStudentLabProgress } from '../services/labMatrixService'
import {
  getLabQueue,
  getVisitingLabs,
  joinLabQueue,
  leaveLabQueue,
  visitingCheckin,
  VisitingCheckinRejected,
} from '../services/labQueueService'
import { uploadResourceFile } from '../services/resourceService'
import type { LabMilestone, StudentLabProgress } from '../types/labMatrix'
import type { LabQueueSnapshot, VisitingLab } from '../types/labQueue'
import type { ScheduleItem } from '../types/student'
import {
  canLeaveQueue,
  formatWaitMinutes,
  ticketPositionLabel,
  validateJoinDraft,
  visitingCheckinMessage,
  visitingLabLabel,
} from '../utils/labQueue'
import './LabQueue.css'

/** Re-check a visiting lab's position this often while checked in, so the presence record stays fresh. */
const VISIT_RECHECK_MS = 60_000
const QUEUE_REFRESH_MS = 30_000
/** A join that gets no answer in this time is reported as an error instead of leaving the button stuck. */
const JOIN_TIMEOUT_MS = 15_000

interface Props {
  /** Labs running now from the student's own schedule. */
  homeLabs: ScheduleItem[]
  /** Bump to reload the queue and visiting labs, for example when the student is called. */
  refreshKey?: number
}

interface LabOption {
  classId: string
  subject: string
  time: string
  buildingName: string
  isVisit: boolean
  checkedIn: boolean
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export default function StudentLabQueuePanel({ homeLabs, refreshKey = 0 }: Props) {
  const [visitingLabs, setVisitingLabs] = useState<VisitingLab[]>([])
  const [progress, setProgress] = useState<StudentLabProgress[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [snapshot, setSnapshot] = useState<LabQueueSnapshot | null>(null)
  const [queueError, setQueueError] = useState<string | null>(null)
  const [reloadTick, setReloadTick] = useState(0)
  const [note, setNote] = useState('')
  const [milestoneId, setMilestoneId] = useState('')
  const [attachmentFileId, setAttachmentFileId] = useState<string | null>(null)
  const [attachmentName, setAttachmentName] = useState('')
  const [uploading, setUploading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [actionMessage, setActionMessage] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const checkinTimer = useRef<number | null>(null)

  const options = useMemo<LabOption[]>(() => {
    const home: LabOption[] = homeLabs.map((item) => ({
      classId: item.class_id,
      subject: item.subject,
      time: item.time,
      buildingName: item.building_name,
      isVisit: false,
      checkedIn: true,
    }))
    const visits: LabOption[] = visitingLabs.map((lab) => ({
      classId: lab.classId,
      subject: lab.subject,
      time: lab.time,
      buildingName: lab.buildingName,
      isVisit: true,
      checkedIn: lab.alreadyCheckedIn,
    }))
    return [...home, ...visits]
  }, [homeLabs, visitingLabs])

  const selected = options.find((option) => option.classId === selectedId) ?? options[0] ?? null
  const selectedVisit = selected?.isVisit ? visitingLabs.find((lab) => lab.classId === selected.classId) : undefined

  // Visiting labs and the student's milestones load once per refresh.
  useEffect(() => {
    const controller = new AbortController()
    getVisitingLabs({ signal: controller.signal })
      .then((labs) => {
        if (!controller.signal.aborted) setVisitingLabs(labs)
      })
      .catch(() => {
        // The list is optional; keep the last one that loaded.
      })
    getStudentLabProgress({ signal: controller.signal })
      .then((items) => {
        if (!controller.signal.aborted) setProgress(items)
      })
      .catch(() => {})
    return () => controller.abort()
  }, [refreshKey])

  // The queue reloads on a timer, on refresh, and on every queue.updated event for the selected lab.
  useEffect(() => {
    if (!selected) {
      setSnapshot(null)
      return
    }
    const controller = new AbortController()
    const load = () => {
      getLabQueue(selected.classId, { signal: controller.signal })
        .then((next) => {
          if (controller.signal.aborted) return
          setSnapshot(next)
          setQueueError(null)
        })
        .catch((err: unknown) => {
          if (!controller.signal.aborted) setQueueError(errorText(err))
        })
    }
    load()
    const timer = window.setInterval(load, QUEUE_REFRESH_MS)
    return () => {
      controller.abort()
      window.clearInterval(timer)
    }
  }, [selected?.classId, refreshKey, reloadTick])

  useWebSocket(selected ? `/ws/session/${selected.classId}` : null, (event) => {
    if (event.type === 'queue.updated') setReloadTick((tick) => tick + 1)
  })

  // A visitor who stays checked in keeps a fresh position by re-checking every minute.
  useEffect(() => {
    if (checkinTimer.current !== null) {
      window.clearInterval(checkinTimer.current)
      checkinTimer.current = null
    }
    if (!selectedVisit?.alreadyCheckedIn) return
    const classId = selectedVisit.classId
    checkinTimer.current = window.setInterval(() => {
      void (async () => {
        try {
          const point = await getCurrentPosition()
          await visitingCheckin(classId, point)
        } catch (err: unknown) {
          if (err instanceof VisitingCheckinRejected) {
            setActionError('You left the visiting lab room. Check in again to stay in the queue.')
          }
          setVisitingLabs(await getVisitingLabs().catch(() => []))
        }
      })()
    }, VISIT_RECHECK_MS)
    return () => {
      if (checkinTimer.current !== null) window.clearInterval(checkinTimer.current)
      checkinTimer.current = null
    }
  }, [selectedVisit?.classId, selectedVisit?.alreadyCheckedIn])

  const milestones: LabMilestone[] = useMemo(() => {
    if (!selected) return []
    const subject = progress.find((item) => item.subject === selected.subject)
    return subject ? subject.milestones.map((entry) => entry.milestone) : []
  }, [progress, selected])

  const myTicket = snapshot?.myTicket ?? null

  const handleCheckin = async () => {
    if (!selectedVisit) return
    setBusy(true)
    setActionError(null)
    setActionMessage(null)
    try {
      const point = await getCurrentPosition()
      const result = await visitingCheckin(selectedVisit.classId, point)
      setActionMessage(`Checked in. You are ${Math.round(result.distanceMeters)} m from the room.`)
      setVisitingLabs(await getVisitingLabs())
      setReloadTick((tick) => tick + 1)
    } catch (err: unknown) {
      if (err instanceof VisitingCheckinRejected) {
        setActionError(visitingCheckinMessage(err.distanceMeters, err.radiusMeters))
      } else {
        setActionError(errorText(err))
      }
    } finally {
      setBusy(false)
    }
  }

  const handleFile = async (file: File | undefined) => {
    if (!file) return
    setUploading(true)
    setActionError(null)
    try {
      const stored = await uploadResourceFile(file)
      setAttachmentFileId(stored.file_id)
      setAttachmentName(file.name)
    } catch (err: unknown) {
      setActionError(errorText(err))
    } finally {
      setUploading(false)
    }
  }

  const handleJoin = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!selected || busy) return
    // The button stays enabled, so a missing note is explained here instead of doing nothing.
    const error = validateJoinDraft({ note, milestoneId: milestoneId || null, attachmentFileId })
    if (error) {
      setActionMessage(null)
      setActionError(error)
      return
    }
    const controller = new AbortController()
    const timeout = window.setTimeout(() => controller.abort(), JOIN_TIMEOUT_MS)
    setBusy(true)
    setActionError(null)
    setActionMessage(null)
    try {
      const next = await joinLabQueue(
        selected.classId,
        { note, milestoneId: milestoneId || null, attachmentFileId },
        { signal: controller.signal },
      )
      setSnapshot(next)
      setNote('')
      setMilestoneId('')
      setAttachmentFileId(null)
      setAttachmentName('')
      setActionMessage('You are in the queue.')
    } catch (err: unknown) {
      setActionError(
        controller.signal.aborted
          ? `The server did not answer within ${JOIN_TIMEOUT_MS / 1000} seconds. Check your connection and try again.`
          : errorText(err),
      )
      // Reload the queue so the page shows what the server really has.
      setReloadTick((tick) => tick + 1)
    } finally {
      window.clearTimeout(timeout)
      setBusy(false)
    }
  }

  const handleLeave = async () => {
    if (!myTicket) return
    setBusy(true)
    setActionError(null)
    try {
      await leaveLabQueue(myTicket.id)
      setReloadTick((tick) => tick + 1)
      setActionMessage('You left the queue.')
    } catch (err: unknown) {
      setActionError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="lab-queue-panel">
      <p className="intro">
        Join the demo queue for a running lab. You must be checked in there as Present to join.
      </p>

      {options.length === 0 && (
        <p className="schedule-empty">
          No lab is running for your subjects right now. Visiting labs appear here 15 minutes before they start.
        </p>
      )}

      {options.length > 0 && selected && (
        <>
          <label className="lab-queue-select">
            <span>Lab</span>
            <select value={selected.classId} onChange={(event) => setSelectedId(event.target.value)}>
              {options.map((option) => (
                <option key={`${option.isVisit ? 'visit' : 'home'}-${option.classId}`} value={option.classId}>
                  {option.isVisit ? 'Visiting: ' : ''}
                  {option.subject} · {option.time}
                </option>
              ))}
            </select>
          </label>
          <p className="lab-queue-meta">
            {selectedVisit
              ? visitingLabLabel(selectedVisit)
              : `${selected.subject} · ${selected.time} · ${selected.buildingName}`}
          </p>

          {selected.isVisit && !selected.checkedIn && (
            <div className="lab-queue-callout">
              <p>This lab belongs to another group. Check in at the room to join its queue.</p>
              <button className="secondary-button" disabled={busy} onClick={handleCheckin} type="button">
                Check in at this lab
              </button>
            </div>
          )}

          {queueError && <p className="error-message" role="alert">{queueError}</p>}

          {snapshot && (
            <div className="lab-queue-status">
              {snapshot.currentGrading && (
                <p className="lab-queue-now">
                  {snapshot.currentGrading.isMine
                    ? 'You are being graded now. Go to the teacher.'
                    : 'A student is being graded now.'}
                </p>
              )}
              <p className="lab-queue-count">
                {snapshot.waiting.length} waiting
                {snapshot.avgMinutesPerStudent > 0 && ` · about ${snapshot.avgMinutesPerStudent} min per student`}
              </p>
            </div>
          )}

          {myTicket && (
            <div
              className={`lab-queue-ticket lab-queue-ticket--${myTicket.status}`}
              role="status"
            >
              <strong className="lab-queue-position">{ticketPositionLabel(myTicket)}</strong>
              {myTicket.status === 'waiting' && myTicket.estimatedWaitMinutes !== null && (
                <span> · Est. wait: {formatWaitMinutes(myTicket.estimatedWaitMinutes)}</span>
              )}
              {myTicket.deferredCount > 0 && <span className="lab-queue-hint"> · Sent to the back once</span>}
              {canLeaveQueue(myTicket) && (
                <button className="secondary-button" disabled={busy} onClick={handleLeave} type="button">
                  Leave queue
                </button>
              )}
            </div>
          )}

          {!myTicket && snapshot && (
            <form className="lab-queue-join" onSubmit={handleJoin}>
              <label>
                <span>Milestone you are demoing</span>
                <select value={milestoneId} onChange={(event) => setMilestoneId(event.target.value)}>
                  <option value="">No milestone</option>
                  {milestones.map((milestone) => (
                    <option key={milestone.id} value={milestone.id}>
                      {milestone.title}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>
                  Note (required){selected.isVisit ? ' · include which past milestone you are demoing' : ''}
                </span>
                <textarea
                  maxLength={500}
                  onChange={(event) => setNote(event.target.value)}
                  placeholder="For example: Lab 2 make-up, binary search"
                  rows={2}
                  value={note}
                />
              </label>
              <label>
                <span>Screenshot or archive (optional)</span>
                <input
                  disabled={uploading}
                  onChange={(event) => void handleFile(event.target.files?.[0])}
                  type="file"
                />
                {attachmentName && <small>Attached: {attachmentName}</small>}
              </label>
              <p className="lab-queue-hint">
                Eligibility: you must be checked in as Present for this lab. A visiting lab needs a check-in within the last two minutes.
              </p>
              <button
                className="primary-button"
                disabled={busy || uploading || (selected.isVisit && !selected.checkedIn)}
                type="submit"
              >
                {busy ? 'Joining…' : uploading ? 'Uploading file…' : 'Join queue'}
              </button>
            </form>
          )}

          {actionMessage && <p className="lab-queue-hint" role="status">{actionMessage}</p>}
          {actionError && <p className="error-message" role="alert">{actionError}</p>}
        </>
      )}
    </div>
  )
}
