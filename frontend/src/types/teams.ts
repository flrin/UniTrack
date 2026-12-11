/** A Teams channel as returned by the backend, already resolved for one class. */
export type TeamsChannelSummary = {
  id: string
  subject: string
  class_type?: string | null
  required_group?: string | null
  team_code?: string | null
  channel_url?: string | null
  note?: string | null
}

/** Body of `PUT /api/teacher/teams`. A null/empty class_type or required_group means "any". */
export type TeacherTeamsPayload = {
  subject: string
  class_type?: string | null
  required_group?: string | null
  team_code?: string | null
  channel_url?: string | null
  note?: string | null
}
