import { useEffect, useState } from 'react'
import { deleteTeacherTeams, getTeacherTeams, upsertTeacherTeams } from '../services/teacherService'
import type { TeacherClass } from '../types/teacher'
import type { TeamsChannelSummary } from '../types/teams'
import {
  buildTeamsPayload,
  buildTeamsScopeOptions,
  findChannelForScope,
  validateTeamsInput,
} from '../utils/teamsChannel'
import type { TeamsScopeOption } from '../utils/teamsChannel'
import './TeacherTeamsPanel.css'

interface Props {
  selected: TeacherClass
  /** Called after a save or removal so the class list (and student-facing chips) reload. */
  onChanged: () => void
}

interface FormProps {
  subject: string
  option: TeamsScopeOption
  existing?: TeamsChannelSummary
  onSaved: () => void
}

/** Remounted (via `key`) whenever the scope or the stored channel changes, so its fields start from the saved values. */
function TeamsChannelForm({ subject, option, existing, onSaved }: FormProps) {
  const [teamCode, setTeamCode] = useState(existing?.team_code ?? '')
  const [channelUrl, setChannelUrl] = useState(existing?.channel_url ?? '')
  const [note, setNote] = useState(existing?.note ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)

  const handleSave = async () => {
    const validationError = validateTeamsInput({ team_code: teamCode, channel_url: channelUrl })
    if (validationError) {
      setError(validationError)
      setStatus(null)
      return
    }
    setBusy(true)
    setError(null)
    try {
      await upsertTeacherTeams(buildTeamsPayload(subject, option.payload, { team_code: teamCode, channel_url: channelUrl, note }))
      setStatus('Saved. Students see it on their class card.')
      onSaved()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleRemove = async () => {
    if (!existing) return
    setBusy(true)
    setError(null)
    try {
      await deleteTeacherTeams(existing.id)
      setStatus('Removed.')
      onSaved()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      className="teams-form"
      onSubmit={(event) => {
        event.preventDefault()
        void handleSave()
      }}
    >
      <label className="teams-field">
        <span>Team join code</span>
        <input
          type="text"
          value={teamCode}
          placeholder="e.g. x7k9p2q"
          maxLength={32}
          onChange={(event) => setTeamCode(event.target.value)}
        />
      </label>
      <label className="teams-field">
        <span>Teams channel link (optional)</span>
        <input
          type="url"
          value={channelUrl}
          placeholder="https://teams.microsoft.com/..."
          maxLength={512}
          onChange={(event) => setChannelUrl(event.target.value)}
        />
      </label>
      <label className="teams-field">
        <span>Instructions (optional)</span>
        <input
          type="text"
          value={note}
          placeholder="e.g. Use your @stud.ubbcluj.ro account"
          maxLength={280}
          onChange={(event) => setNote(event.target.value)}
        />
      </label>

      {error && <p className="teams-panel-error">{error}</p>}
      {status && !error && <p className="teams-panel-status">{status}</p>}

      <div className="teams-form-actions">
        <button className="teams-primary-button" disabled={busy} type="submit">
          {existing ? 'Update' : 'Save'}
        </button>
        {existing && (
          <button className="secondary-button" disabled={busy} onClick={handleRemove} type="button">
            Remove
          </button>
        )}
      </div>
    </form>
  )
}

/** Teacher-side editor for the Teams code of the selected class's subject. */
export default function TeacherTeamsPanel({ selected, onChanged }: Props) {
  const subject = selected.subject
  const options = buildTeamsScopeOptions({
    subject,
    class_type: selected.class_type,
    required_group: selected.required_group,
    group: selected.group,
  })

  const [scopeKey, setScopeKey] = useState<TeamsScopeOption['key']>(options[0].key)
  const [channels, setChannels] = useState<TeamsChannelSummary[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)

  useEffect(() => {
    let active = true
    getTeacherTeams(subject)
      .then((list) => {
        if (!active) return
        setChannels(list)
        setLoadError(null)
      })
      .catch((err: unknown) => {
        if (!active) return
        setLoadError(err instanceof Error ? err.message : String(err))
      })
    return () => {
      active = false
    }
  }, [subject, reloadToken])

  const option = options.find((item) => item.key === scopeKey) ?? options[0]
  const subjectChannels = (channels ?? []).filter(
    (channel) => channel.subject.trim().toLowerCase() === subject.trim().toLowerCase(),
  )
  const existing = findChannelForScope(subjectChannels, option.payload)

  const handleSaved = () => {
    setReloadToken((prev) => prev + 1)
    onChanged()
  }

  return (
    <section className="dashboard-card teams-panel" style={{ marginTop: 24 }}>
      <h2>MS Teams code</h2>
      <p className="intro">
        One join code or channel link per scope. The most specific scope wins for each class.
      </p>

      <div className="teams-scope-options" role="radiogroup" aria-label="Teams code scope">
        {options.map((item) => {
          const isSet = Boolean(findChannelForScope(subjectChannels, item.payload))
          return (
            <label className="teams-scope-option" key={item.key}>
              <input
                checked={item.key === option.key}
                name="teams-scope"
                onChange={() => setScopeKey(item.key)}
                type="radio"
                value={item.key}
              />
              <span>{item.label}</span>
              {isSet && <span className="teams-saved-tag">Set</span>}
            </label>
          )
        })}
      </div>

      {loadError && <p className="teams-panel-error">{loadError}</p>}
      {channels === null && !loadError && <p className="intro">Loading Teams settings...</p>}
      {channels !== null && (
        <TeamsChannelForm
          key={`${subject}|${option.key}|${existing?.id ?? 'none'}`}
          subject={subject}
          option={option}
          existing={existing}
          onSaved={handleSaved}
        />
      )}
    </section>
  )
}
