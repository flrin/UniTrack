import { useState } from 'react'
import { startMicrosoftLogin, takePendingAuthError } from '../services/authService'

interface Props {
  intro: string
}

/** The one sign-in option. Students use @stud.ubbcluj.ro and teachers @ubbcluj.ro; the tenant enforces MFA. */
export default function MicrosoftSignIn({ intro }: Props) {
  const [error, setError] = useState(() => takePendingAuthError() ?? '')
  const [isStarting, setIsStarting] = useState(false)

  const handleClick = async () => {
    setIsStarting(true)
    setError('')
    try {
      await startMicrosoftLogin()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start sign-in. Try again.')
      setIsStarting(false)
    }
  }

  return (
    <div className="microsoft-sign-in">
      <p className="intro">{intro}</p>
      <p className="field-help">Use your UBB Microsoft account (@stud.ubbcluj.ro or @ubbcluj.ro).</p>
      {error && (
        <p className="error-message" role="alert">
          {error}
        </p>
      )}
      <button className="primary-button" disabled={isStarting} onClick={handleClick} type="button">
        {isStarting ? 'Opening Microsoft…' : 'Sign in with Microsoft'}
      </button>
    </div>
  )
}
