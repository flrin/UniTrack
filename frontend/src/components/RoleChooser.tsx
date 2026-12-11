import './RoleChooser.css'

interface Props {
  onChooseStudent: () => void
  onChooseTeacher: () => void
  /** The native apps are student-only, so they pass false. */
  showTeacherOption?: boolean
}

/** Shown when nobody is logged in: the person picks a role, and the app opens that role's login page. */
export default function RoleChooser({ onChooseStudent, onChooseTeacher, showTeacherOption = true }: Props) {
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
          {showTeacherOption ? (
            <button className="role-chooser-option" onClick={onChooseTeacher} type="button">
              <strong>I am a teacher</strong>
              <span>Your classes, rosters and class tools.</span>
            </button>
          ) : null}
        </div>
      </section>
    </main>
  )
}
