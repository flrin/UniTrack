import { useEffect, useRef, useState } from 'react'
import type { TeamsChannelSummary } from '../types/teams'
import './TeamsChannelBadge.css'

const COPIED_FEEDBACK_MS = 2000

async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || !navigator.clipboard) return false
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

/**
 * Compact Teams pill for one class: the join code with a one-click copy, the
 * channel link when one exists, and the teacher's note.
 */
export default function TeamsChannelBadge({ teams }: { teams: TeamsChannelSummary }) {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [])

  const code = teams.team_code?.trim() ?? ''
  const channelUrl = teams.channel_url?.trim() ?? ''
  if (!code && !channelUrl) return null

  const handleCopy = async () => {
    const ok = await copyText(code)
    if (!ok) return
    setCopied(true)
    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS)
  }

  return (
    <div className="teams-badge">
      <span className="teams-badge-label">MS Teams</span>
      {code && <code className="teams-badge-code">{code}</code>}
      {code && (
        <button className="teams-badge-button" onClick={handleCopy} type="button">
          {copied ? 'Copied!' : 'Copy Code'}
        </button>
      )}
      {channelUrl && (
        <a className="teams-badge-button" href={channelUrl} rel="noreferrer" target="_blank">
          Open Channel
        </a>
      )}
      {teams.note && (
        <span className="teams-badge-note" title={teams.note}>
          {teams.note}
        </span>
      )}
    </div>
  )
}
