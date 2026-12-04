import { useEffect, useMemo, useState } from 'react'
import { useNow } from '../hooks/useNow'
import { getStudentCommutes } from '../services/commuteService'
import { notifyCommuteAlert } from '../services/notificationService'
import type { CommuteLeg } from '../types/commute'
import {
  buildMapsLink,
  evaluateCommuteState,
  formatLeaveByLabel,
  formatTightWarning,
  formatTravelSummary,
  minutesUntilLeave,
  type CommuteState,
} from '../utils/commute'
import './CommuteAlertCard.css'

const REFRESH_MS = 60_000

export interface ActiveCommute {
  leg: CommuteLeg
  state: Exclude<CommuteState, 'ended'>
  minutesToLeave: number
}

interface CommuteAlertViewProps {
  loaded: boolean
  error: string | null
  totalLegs: number
  active: ActiveCommute[]
}

/** Presentational list of today's commutes and their current state. */
export function CommuteAlertView({ loaded, error, totalLegs, active }: CommuteAlertViewProps) {
  if (error) {
    return (
      <p className="error-message" role="alert">
        {error}
      </p>
    )
  }
  if (!loaded) return <p className="schedule-empty">Checking commutes…</p>
  if (totalLegs === 0) {
    return <p className="schedule-empty">No back-to-back classes in different buildings today.</p>
  }
  if (active.length === 0) {
    return <p className="schedule-empty">All commutes for today are done.</p>
  }

  return (
    <ul className="commute-list">
      {active.map(({ leg, state, minutesToLeave }) => (
        <li className={`commute-item commute-item--${state}`} key={`${leg.from_class_id}->${leg.to_class_id}`}>
          <div className="commute-stop">
            <span className="commute-stop-label">From</span>
            <span className="commute-stop-name">
              {leg.from_building}
              {leg.from_room ? ` · ${leg.from_room}` : ''}
            </span>
          </div>
          <div className="commute-connector">
            <div className="commute-connector-row">
              <span aria-hidden="true" className="commute-arrow">↓</span>
              <span className="commute-meta">
                {formatTravelSummary(leg)} · {formatLeaveByLabel(leg)}
              </span>
            </div>
            {leg.tight_connection && (
              <span className="commute-pill commute-pill--tight">{formatTightWarning(leg)}</span>
            )}
          </div>
          <div className="commute-stop">
            <span className="commute-stop-label">To</span>
            <span className="commute-stop-name">
              {leg.to_building}
              {leg.to_room ? ` · ${leg.to_room}` : ''}
            </span>
            <span className="commute-stop-subject">{leg.to_subject}</span>
          </div>
          {state === 'heads_up' && (
            <p className="commute-banner commute-banner--warn">
              Get ready to leave in {minutesToLeave} min
            </p>
          )}
          {state === 'leave_now' && (
            <>
              <p className="commute-banner commute-banner--now">
                Leave now for {leg.to_subject}
                {leg.to_room ? ` in ${leg.to_room}` : ''}!
              </p>
              <a className="commute-maps-link" href={buildMapsLink(leg)} rel="noreferrer" target="_blank">
                Open in Maps
              </a>
            </>
          )}
        </li>
      ))}
    </ul>
  )
}

/** Commutes for today, with in-app banners and browser notifications at heads-up and leave-now. */
export default function CommuteAlertCard() {
  const nowMs = useNow()
  const [legs, setLegs] = useState<CommuteLeg[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()

    const load = () => {
      getStudentCommutes({}, { signal: controller.signal })
        .then((items) => {
          if (controller.signal.aborted) return
          setLegs(items)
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
  }, [])

  const active = useMemo<ActiveCommute[]>(
    () =>
      (legs ?? []).flatMap((leg) => {
        const state = evaluateCommuteState(leg, nowMs)
        if (state === 'ended') return []
        return [{ leg, state, minutesToLeave: minutesUntilLeave(leg, nowMs) }]
      }),
    [legs, nowMs],
  )

  useEffect(() => {
    for (const item of active) {
      if (item.state === 'heads_up') {
        notifyCommuteAlert(
          'warn',
          item.leg,
          'Get ready to leave',
          `Leave in ${item.minutesToLeave} min for ${item.leg.to_subject}.`,
        )
      } else if (item.state === 'leave_now') {
        const room = item.leg.to_room ? ` in ${item.leg.to_room}` : ''
        notifyCommuteAlert('now', item.leg, 'Leave now', `Leave now for ${item.leg.to_subject}${room}!`)
      }
    }
  }, [active])

  return (
    <section className="dashboard-card commute-card" style={{ marginTop: 24 }}>
      <h2>Commutes today</h2>
      <p className="intro">
        Back-to-back classes in different buildings. Alerts start 5 minutes before you need to leave.
      </p>
      <CommuteAlertView
        active={active}
        error={error}
        loaded={legs !== null}
        totalLegs={legs?.length ?? 0}
      />
    </section>
  )
}
