import type { BonusPointSummaryRow } from '../types/bonusPoints'

export const PRESET_POINTS: readonly number[] = [0.25, 0.5, 1]
export const MAX_POINTS = 100
export const MAX_REASON_LENGTH = 240

/** Breakdown order and the labels shown to students. */
export const CLASS_TYPE_LABELS: Record<string, string> = {
  Curs: 'Lecture',
  Seminar: 'Seminar',
  Laborator: 'Lab',
  Other: 'Other',
}
const BREAKDOWN_ORDER = ['Curs', 'Seminar', 'Laborator', 'Other'] as const

/** Class-type filter options for the teacher summary (value sent to the API, label shown). */
export const CLASS_TYPE_FILTERS: ReadonlyArray<{ value: string; label: string }> = [
  { value: '', label: 'All class types' },
  { value: 'Curs', label: 'Lecture' },
  { value: 'Seminar', label: 'Seminar' },
  { value: 'Laborator', label: 'Lab' },
]

export type AwardDraftResult =
  | { ok: true; points: number; reason: string | null }
  | { ok: false; error: string }

/**
 * Checks one award before it is sent. Mirrors the backend rules: non-zero, within ±100,
 * and a reason is mandatory when points are removed.
 */
export function validateAwardDraft(pointsInput: string | number, reasonInput = ''): AwardDraftResult {
  const text = String(pointsInput).trim()
  if (!text) return { ok: false, error: 'Enter how many points to give or remove.' }

  const points = Number(text.replace(',', '.'))
  if (!Number.isFinite(points)) return { ok: false, error: 'Points must be a number.' }
  if (points === 0) return { ok: false, error: 'Points must be non-zero.' }
  if (Math.abs(points) > MAX_POINTS) {
    return { ok: false, error: `Points must be between -${MAX_POINTS} and ${MAX_POINTS}.` }
  }

  const reason = reasonInput.trim()
  if (reason.length > MAX_REASON_LENGTH) {
    return { ok: false, error: `The note can have at most ${MAX_REASON_LENGTH} characters.` }
  }
  if (points < 0 && !reason) {
    return { ok: false, error: 'A note is required when removing points.' }
  }
  return { ok: true, points: roundPoints(points), reason: reason || null }
}

export function roundPoints(value: number): number {
  return Math.round(value * 10000) / 10000 + 0
}

function trimNumber(value: number): string {
  return String(Number(value.toFixed(2)))
}

/** "1.25 pts" */
export function formatPoints(value: number): string {
  return `${trimNumber(value)} pts`
}

/** "+0.25" or "-0.25" */
export function formatSignedPoints(value: number): string {
  if (value === 0) return '0'
  return `${value > 0 ? '+' : '-'}${trimNumber(Math.abs(value))}`
}

/** Roster Activity cell: "1.25 pts (+0.25 today)". The session part is omitted when it is zero. */
export function rosterActivityLabel(subjectTotal: number, sessionDelta: number): string {
  const total = formatPoints(subjectTotal)
  return sessionDelta === 0 ? total : `${total} (${formatSignedPoints(sessionDelta)} today)`
}

export function classTypeLabel(classType: string): string {
  return CLASS_TYPE_LABELS[classType] ?? classType
}

export interface BreakdownPill {
  key: string
  label: string
  value: number
}

/** Non-zero per-class-type totals, in lecture / seminar / lab / other order. */
export function breakdownPills(breakdown: Record<string, number>): BreakdownPill[] {
  return BREAKDOWN_ORDER.filter((key) => (breakdown[key] ?? 0) !== 0).map((key) => ({
    key,
    label: CLASS_TYPE_LABELS[key],
    value: breakdown[key],
  }))
}

/** Toast text for a `bonus.awarded` event, for example "+0.25 pts in Baze de date!". */
export function bonusToastMessage(event: { subject: string; points: number }): string {
  return `${formatSignedPoints(event.points)} pts in ${event.subject}!`
}

const CSV_HEADER = ['Student', 'Group', 'Subject', 'Total', 'Lecture', 'Seminar', 'Lab', 'Other']

function csvCell(value: string | number): string {
  const text = String(value)
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** CSV of the teacher's subject totals, one row per student. */
export function buildActivityCsv(rows: readonly BonusPointSummaryRow[]): string {
  const lines = [CSV_HEADER.join(',')]
  for (const row of rows) {
    lines.push(
      [
        row.student_name,
        row.group,
        row.subject,
        row.total_points,
        row.breakdown_by_type.Curs ?? 0,
        row.breakdown_by_type.Seminar ?? 0,
        row.breakdown_by_type.Laborator ?? 0,
        row.breakdown_by_type.Other ?? 0,
      ]
        .map(csvCell)
        .join(','),
    )
  }
  return lines.join('\r\n')
}
