import { useEffect, useState } from 'react'
import './App.css'
import StudentConfigForm from './components/StudentConfigForm'
import DashboardPage from './pages/DashboardPage'
import TeacherPage from './pages/TeacherPage'
import { isTeacherViewLocation } from './services/apiClient'
import { clearStudentConfig, getSavedStudentConfig } from './services/studentService'
import type { StudentConfig } from './types/student'

function App() {
  const [isTeacherView, setIsTeacherView] = useState(isTeacherViewLocation)
  const [config, setConfig] = useState<StudentConfig | null>(getSavedStudentConfig)

  useEffect(() => {
    const handlePopState = () => {
      setIsTeacherView(isTeacherViewLocation())
    }
    window.addEventListener('popstate', handlePopState)
    window.addEventListener('hashchange', handlePopState)
    return () => {
      window.removeEventListener('popstate', handlePopState)
      window.removeEventListener('hashchange', handlePopState)
    }
  }, [])

  const navigateToTeacher = () => {
    if (typeof window !== 'undefined') {
      window.history.pushState(null, '', '/teacher')
    }
    setIsTeacherView(true)
  }

  const navigateToStudent = () => {
    if (typeof window !== 'undefined') {
      window.history.pushState(null, '', '/')
    }
    setIsTeacherView(false)
  }

  const handleLogout = () => {
    clearStudentConfig()
    setConfig(null)
    navigateToStudent()
  }

  if (isTeacherView) {
    return (
      <TeacherPage
        onLogout={navigateToStudent}
        onSwitchToStudent={navigateToStudent}
      />
    )
  }

  return (
    <div>
      <div style={{ position: 'fixed', top: 12, right: 12, zIndex: 1000 }}>
        <button
          className="secondary-button"
          onClick={navigateToTeacher}
          type="button"
          style={{ background: '#fff', boxShadow: '0 2px 8px rgba(0,0,0,0.1)' }}
        >
          Teacher View →
        </button>
      </div>
      {config ? (
        <DashboardPage
          config={config}
          onEditConfig={() => setConfig(null)}
          onLogout={handleLogout}
        />
      ) : (
        <StudentConfigForm onSaved={setConfig} />
      )}
    </div>
  )
}

export default App
