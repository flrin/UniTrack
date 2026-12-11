import MicrosoftSignIn from './MicrosoftSignIn'

interface Props {
  onBack: () => void
}

/** Teacher sign-in page. Teachers sign in with their UBB Microsoft account, like students do. */
export default function TeacherLoginForm({ onBack }: Props) {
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
        <MicrosoftSignIn intro="Sign in with your @ubbcluj.ro account to load your classes and the live student roster." />
      </section>
    </main>
  )
}
