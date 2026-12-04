import { useEffect, useState } from 'react'
import './App.css'
import RoleChooser from './components/RoleChooser'
import StudentConfigForm from './components/StudentConfigForm'
import TeacherLoginForm from './components/TeacherLoginForm'
import DashboardPage from './pages/DashboardPage'
import TeacherPage from './pages/TeacherPage'
import { isNativeApp } from './platform/native'
import { getAuthToken, isTeacherViewLocation } from './services/apiClient'
import { clearStudentConfig, getSavedStudentConfig } from './services/studentService'
import type { StudentConfig } from './types/student'

function App() {
  const [isTeacherView, setIsTeacherView] = useState(isTeacherViewLocation)
  // The teacher login page shows until the teacher ID is checked and saved.
  const [teacherSignedIn, setTeacherSignedIn] = useState<boolean>(
    () => isTeacherViewLocation() && getAuthToken() !== null,
  )
  const [config, setConfig] = useState<StudentConfig | null>(getSavedStudentConfig)
  // Nobody logged in (first visit, or after logout): ask who the person is before a login page.
  // The native apps are student-only, so they go straight to student setup.
  const [showChooser, setShowChooser] = useState<boolean>(() => config === null && !isNativeApp())
  // "Edit configuration" from the dashboard reuses Student Setup; Back returns to the dashboard.
  const [editingConfig, setEditingConfig] = useState(false)

  useEffect(() => {
    const handlePopState = () => {
      const onTeacherPage = isTeacherViewLocation()
      setIsTeacherView(onTeacherPage)
      setTeacherSignedIn(onTeacherPage && getAuthToken() !== null)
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
    setTeacherSignedIn(getAuthToken() !== null)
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
    setTeacherSignedIn(false)
    setShowChooser(true)
    navigateToStudent()
  }

  const backToChooserFromTeacher = () => {
    setShowChooser(true)
    navigateToStudent()
  }

  if (isTeacherView) {
    return teacherSignedIn ? (
      <TeacherPage onLogout={handleTeacherLogout} />
    ) : (
      <TeacherLoginForm
        onBack={backToChooserFromTeacher}
        onSignedIn={() => setTeacherSignedIn(true)}
      />
    )
  }

  if (showChooser) {
    return (
      <RoleChooser
        onChooseStudent={() => setShowChooser(false)}
        onChooseTeacher={navigateToTeacher}
        showTeacherOption={!isNativeApp()}
      />
    )
  }

  if (config && !editingConfig) {
    return (
      <DashboardPage
        config={config}
        onEditConfig={() => setEditingConfig(true)}
        onLogout={handleLogout}
      />
    )
  }

  return (
    <StudentConfigForm
      onBack={editingConfig ? () => setEditingConfig(false) : () => setShowChooser(true)}
      onSaved={(saved) => {
        setConfig(saved)
        setEditingConfig(false)
      }}
    />
  )
}

export default App
