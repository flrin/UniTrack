import type { TeacherTeamsPayload, TeamsChannelSummary } from '../types/teams'

export const TEAMS_CLASS_TYPES = ['Curs', 'Laborator', 'Seminar'] as const

const CLASS_TYPE_LABELS: Record<string, string> = {
  Curs: 'Lecture',
  Laborator: 'Lab',
  Seminar: 'Seminar',
}

function asTrimmedOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

/** Parses one Teams channel object from any API response. Returns null when malformed. */
export function parseTeamsSummary(raw: unknown): TeamsChannelSummary | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  if (typeof record.id !== 'string' || typeof record.subject !== 'string') return null
  return {
    id: record.id,
    subject: record.subject,
    class_type: asTrimmedOrNull(record.class_type),
    required_group: asTrimmedOrNull(record.required_group),
    team_code: asTrimmedOrNull(record.team_code),
    channel_url: asTrimmedOrNull(record.channel_url),
    note: asTrimmedOrNull(record.note),
  }
}

export function isCourseClassType(classType: string | null | undefined): boolean {
  const lowered = classType?.trim().toLowerCase()
  return lowered === 'curs' || lowered === 'course' || lowered === 'lecture'
}

/** Maps a raw class type to one of the Teams-supported types, or null. */
export function canonicalTeamsClassType(classType: string | null | undefined): string | null {
  const lowered = classType?.trim().toLowerCase()
  return TEAMS_CLASS_TYPES.find((type) => type.toLowerCase() === lowered) ?? null
}

export type TeamsScopeOption = {
  key: 'course' | 'class_type' | 'group'
  label: string
  payload: { class_type: string | null; required_group: string | null }
}

export type TeamsScopeSource = {
  subject: string
  class_type?: string | null
  required_group?: string | null
  group?: string | null
}

/**
 * Scope choices for one selected class, least to most specific: the whole course,
 * this class type, and this subgroup. Lectures cover several groups, so the group
 * option is only offered for non-lecture classes.
 */
export function buildTeamsScopeOptions(source: TeamsScopeSource): TeamsScopeOption[] {
  const options: TeamsScopeOption[] = [
    {
      key: 'course',
      label: `All classes of ${source.subject}`,
      payload: { class_type: null, required_group: null },
    },
  ]

  const classType = canonicalTeamsClassType(source.class_type)
  if (classType) {
    const typeLabel = CLASS_TYPE_LABELS[classType] ?? classType
    options.push({
      key: 'class_type',
      label: `Only ${typeLabel} (${source.subject})`,
      payload: { class_type: classType, required_group: null },
    })
  }

  const group = asTrimmedOrNull(source.required_group) ?? asTrimmedOrNull(source.group)
  if (group && !isCourseClassType(source.class_type)) {
    options.push({
      key: 'group',
      label: `Only this group (${group})`,
      payload: { class_type: null, required_group: group },
    })
  }

  return options
}

/** Finds the stored channel that exactly matches a scope payload. */
export function findChannelForScope(
  channels: readonly TeamsChannelSummary[],
  payload: { class_type: string | null; required_group: string | null },
): TeamsChannelSummary | undefined {
  return channels.find(
    (channel) =>
      (channel.class_type ?? '') === (payload.class_type ?? '') &&
      (channel.required_group ?? '') === (payload.required_group ?? ''),
  )
}

/** Client-side mirror of the backend rules; returns an error message or null. */
export function validateTeamsInput(input: { team_code: string; channel_url: string }): string | null {
  const code = input.team_code.trim()
  const url = input.channel_url.trim()
  if (!code && !url) return 'Enter a Teams join code, a channel link, or both.'
  if (url && !/^https?:\/\//i.test(url)) return 'The channel link must start with https:// or http://.'
  return null
}

export function buildTeamsPayload(
  subject: string,
  scope: { class_type: string | null; required_group: string | null },
  input: { team_code: string; channel_url: string; note: string },
): TeacherTeamsPayload {
  return {
    subject,
    class_type: scope.class_type,
    required_group: scope.required_group,
    team_code: input.team_code.trim() || null,
    channel_url: input.channel_url.trim() || null,
    note: input.note.trim() || null,
  }
}
