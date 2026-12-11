import type { FormEvent } from 'react'
import { useState } from 'react'
import { completeLink } from '../services/authService'
import type { AuthRole } from '../services/apiClient'

interface Props {
  link: string
  role: AuthRole
  onLinked: (session: { token: string; role: AuthRole }) => void
  onCancel: () => void
}

/**
 * Shown once, on the first Microsoft sign-in for an account. The login ID from the university
 * ties this Microsoft account to the user's existing record. After that, Microsoft is the only way in.
 */
export default function LinkAccountForm({ link, role, onLinked, onCancel }: Props) {
  const [userId, setUserId] = useState('')
  const [error, setError] = useState('')
  const [isLinking, setIsLinking] = useState(false)

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const trimmed = userId.trim()
    if (!trimmed || isLinking) return
    setIsLinking(true)
    setError('')
    try {
      onLinked(await completeLink(link, trimmed))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not link your account.')
      setIsLinking(false)
    }
  }

  const heading = role === 'teacher' ? 'Link your teacher account' : 'Link your student account'

  return (
    <main className="config-page">
      <section className="config-card page-enter" aria-labelledby="link-account-title">
        <div className="page-back">
          <button className="secondary-button" onClick={onCancel} type="button">
            ← Back
          </button>
        </div>
        <div className="eyebrow">First sign-in</div>
        <h1 id="link-account-title">{heading}</h1>
        <p className="intro">
          Your Microsoft account is verified. Enter the login ID your administrator gave you to link
          it to your UniTrack account. You only do this once.
        </p>

        <form onSubmit={handleSubmit}>
          <label htmlFor="link-user-id">Login ID</label>
          <input
            autoComplete="off"
            className="text-input"
            id="link-user-id"
            onChange={(event) => {
              setUserId(event.target.value)
              if (error) setError('')
            }}
            placeholder="Paste your login ID"
            type="text"
            value={userId}
          />

          {error && (
            <p className="error-message" role="alert">
              {error}
            </p>
          )}
          <button className="primary-button" disabled={!userId.trim() || isLinking} type="submit">
            {isLinking ? 'Linking…' : 'Link and continue'}
          </button>
        </form>
      </section>
    </main>
  )
}
