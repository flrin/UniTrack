import type { FormEvent } from 'react'
import { useState } from 'react'
import { saveAuthToken } from '../services/apiClient'
import { getTeacherClasses } from '../services/teacherService'

interface Props {
  onSignedIn: () => void
  onBack: () => void
}

/** Teacher login page: checks the teacher ID with the server before saving it. */
export default function TeacherLoginForm({ onSignedIn, onBack }: Props) {
  const [tokenInput, setTokenInput] = useState('')
  const [error, setError] = useState('')
  const [isChecking, setIsChecking] = useState(false)

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const trimmed = tokenInput.trim()
    if (!trimmed || isChecking) return
    setIsChecking(true)
    setError('')
    // Check the ID before saving it, so a student's ID is never stored as the teacher token.
    try {
      await getTeacherClasses(trimmed)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setIsChecking(false)
      return
    }
    saveAuthToken(trimmed)
    onSignedIn()
  }

  return (
    <main className="config-page">
      <section className="config-card page-enter" aria-labelledby="teacher-login-title">
        <div className="page-back">
          <button className="secondary-button" onClick={onBack} type="button">
            ← Back
          </button>
        </div>
        <div className="eyebrow">Teacher sign in</div>
        <h1 id="teacher-login-title">Sign in to your classes</h1>
        <p className="intro">
          Enter your teacher ID to load your classes and the live student roster.
        </p>

        <form onSubmit={handleSubmit}>
          <label htmlFor="teacher-token">Teacher ID Token</label>
          <input
            className="text-input"
            id="teacher-token"
            onChange={(event) => {
              setTokenInput(event.target.value)
              if (error) setError('')
            }}
            placeholder="Paste your teacher UUID"
            type="text"
            value={tokenInput}
          />

          {error && <p className="error-message" role="alert">{error}</p>}
          <button className="primary-button" disabled={!tokenInput.trim() || isChecking} type="submit">
            {isChecking ? 'Checking…' : 'Sign in'}
          </button>
        </form>
      </section>
    </main>
  )
}
