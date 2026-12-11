import { useEffect, useState } from 'react'
import './App.css'
import LinkAccountForm from './components/LinkAccountForm'
import RoleChooser from './components/RoleChooser'
import StudentConfigForm from './components/StudentConfigForm'
import TeacherLoginForm from './components/TeacherLoginForm'
import DashboardPage from './pages/DashboardPage'
import TeacherPage from './pages/TeacherPage'
import { closeAuthBrowser, listenForNativeAuthReturn } from './platform/auth'
import { isNativeApp } from './platform/native'
import {
  type AuthRole,
  clearRoleToken,
  getAuthToken,
  isTeacherViewLocation,
  saveRoleToken,
} from './services/apiClient'
import {
  type AuthReturn,
  endServerSession,
  parseAuthReturn,
  setPendingAuthError,
} from './services/authService'
import { stopBackgroundAttendance } from './services/backgroundAttendance'
import { clearStudentConfig, getSavedStudentConfig } from './services/studentService'
import type { StudentConfig } from './types/student'

function App() {
  const [isTeacherView, setIsTeacherView] = useState(isTeacherViewLocation)
  // The teacher login page shows until the teacher signs in with Microsoft.
  const [teacherSignedIn, setTeacherSignedIn] = useState<boolean>(
    () => isTeacherViewLocation() && getAuthToken() !== null,
  )
  const [config, setConfig] = useState<StudentConfig | null>(getSavedStudentConfig)
  // Nobody logged in (first visit, or after logout): ask who the person is before a login page.
  // The native apps are student-only, so they go straight to student setup.
  const [showChooser, setShowChooser] = useState<boolean>(() => config === null && !isNativeApp())
  // "Edit configuration" from the dashboard reuses Student Setup; Back returns to the dashboard.
  const [editingConfig, setEditingConfig] = useState(false)
  // A first Microsoft sign-in shows this step: the account's login ID links it to the user record.
  const [pendingLink, setPendingLink] = useState<{ link: string; role: AuthRole } | null>(null)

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
    // eslint-disable-next-line react-hooks/exhaustive-deps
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

  // A signed-in person goes to the teacher page or to student setup, without reloading.
  const enterSignedIn = (role: AuthRole) => {
    setPendingLink(null)
    if (role === 'teacher') {
      window.history.replaceState(null, '', '/teacher')
      setIsTeacherView(true)
      setTeacherSignedIn(true)
      return
    }
    window.history.replaceState(null, '', '/')
    setIsTeacherView(false)
    setShowChooser(false)
  }

  // Reads the result that came back from Microsoft (web callback page, or the native app reopening).
  const applyAuthReturn = (result: AuthReturn) => {
    if (result.kind === 'error') {
      setPendingAuthError(result.message)
      return
    }
    if (result.kind === 'link') {
      setPendingLink({ link: result.link, role: result.role })
      return
    }
    saveRoleToken(result.role, result.token)
    enterSignedIn(result.role)
  }

  useEffect(() => {
    const result = parseAuthReturn(window.location.href)
    if (result) {
      // Remove the token from the address bar and history straight away.
      window.history.replaceState(null, '', window.location.pathname + window.location.search)
      applyAuthReturn(result)
    }
    let stopListening: (() => void) | undefined
    let active = true
    void listenForNativeAuthReturn((url) => {
      const nativeResult = parseAuthReturn(url)
      if (!nativeResult) return
      void closeAuthBrowser()
      applyAuthReturn(nativeResult)
    }).then((stop) => {
      if (active) stopListening = stop
      else stop()
    })
    return () => {
      active = false
      stopListening?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const handleLogout = () => {
    void endServerSession('student')
    void stopBackgroundAttendance()
    clearStudentConfig()
    setConfig(null)
    setShowChooser(true)
    navigateToStudent()
  }

  // Teacher logout keeps any student session, so choosing student afterwards opens the saved dashboard.
  const handleTeacherLogout = () => {
    void endServerSession('teacher')
    clearRoleToken('teacher')
    setTeacherSignedIn(false)
    setShowChooser(true)
    navigateToStudent()
  }

  const backToChooserFromTeacher = () => {
    setShowChooser(true)
    navigateToStudent()
  }

  if (pendingLink) {
    return (
      <LinkAccountForm
        link={pendingLink.link}
        role={pendingLink.role}
        onCancel={() => setPendingLink(null)}
        onLinked={({ token, role }) => {
          saveRoleToken(role, token)
          enterSignedIn(role)
        }}
      />
    )
  }

  if (isTeacherView) {
    return teacherSignedIn ? (
      <TeacherPage onLogout={handleTeacherLogout} />
    ) : (
      <TeacherLoginForm onBack={backToChooserFromTeacher} />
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
