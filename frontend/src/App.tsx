import { useEffect, useState } from 'react'
import './App.css'
import RoleChooser from './components/RoleChooser'
import StudentConfigForm from './components/StudentConfigForm'
import DashboardPage from './pages/DashboardPage'
import TeacherPage from './pages/TeacherPage'
import { isTeacherViewLocation } from './services/apiClient'
import { clearStudentConfig, getSavedStudentConfig } from './services/studentService'
import type { StudentConfig } from './types/student'

function App() {
  const [isTeacherView, setIsTeacherView] = useState(isTeacherViewLocation)
  const [config, setConfig] = useState<StudentConfig | null>(getSavedStudentConfig)
  // Nobody logged in (first visit, or after logout): ask who the person is before a login page.
  const [showChooser, setShowChooser] = useState<boolean>(() => config === null)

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
    setShowChooser(true)
    navigateToStudent()
  }

  // Teacher logout keeps any student session, so choosing student afterwards opens the saved dashboard.
  const handleTeacherLogout = () => {
    setShowChooser(true)
    navigateToStudent()
  }

  if (isTeacherView) {
    return <TeacherPage onLogout={handleTeacherLogout} />
  }

  if (showChooser) {
    return (
      <RoleChooser
        onChooseStudent={() => setShowChooser(false)}
        onChooseTeacher={navigateToTeacher}
      />
    )
  }

  return config ? (
    <DashboardPage
      config={config}
      onEditConfig={() => setConfig(null)}
      onLogout={handleLogout}
    />
  ) : (
    <StudentConfigForm onSaved={setConfig} />
  )
}

export default App
