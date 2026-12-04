import './RoleChooser.css'

interface Props {
  onChooseStudent: () => void
  onChooseTeacher: () => void
}

/** Shown when nobody is logged in: the person picks a role, and the app opens that role's login page. */
export default function RoleChooser({ onChooseStudent, onChooseTeacher }: Props) {
  return (
    <main className="config-page">
      <section className="config-card role-chooser page-enter">
        <div className="eyebrow">UniTrack</div>
        <h1>Who are you?</h1>
        <p className="intro">Choose your role to sign in.</p>
        <div className="role-chooser-options">
          <button className="role-chooser-option" onClick={onChooseStudent} type="button">
            <strong>I am a student</strong>
            <span>Your schedule, attendance and course tools.</span>
          </button>
          <button className="role-chooser-option" onClick={onChooseTeacher} type="button">
            <strong>I am a teacher</strong>
            <span>Your classes, rosters and class tools.</span>
          </button>
        </div>
      </section>
    </main>
  )
}
