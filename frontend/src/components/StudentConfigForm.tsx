import type { FormEvent } from 'react'
import { useEffect, useState } from 'react'
import { getAuthToken } from '../services/apiClient'
import {
  getOptionalCourses,
  getSavedStudentConfig,
  isValidBaseGroup,
  saveStudentConfig,
  STUDENT_CONFIG_ENDPOINT,
} from '../services/studentService'
import type { StudentConfig } from '../types/student'
import type { ElectiveInsight as ElectiveInsightData } from '../types/electiveReview'
import { getElectiveInsights } from '../services/electiveReviewService'
import ElectiveInsight from './ElectiveInsight'
import MicrosoftSignIn from './MicrosoftSignIn'

type OptionalsLoadState = {
  key: string
  courses: string[]
  error: string
}

export default function StudentConfigForm({
  onSaved,
  onBack,
}: {
  onSaved: (config: StudentConfig) => void
  onBack: () => void
}) {
  // The session comes from Microsoft sign-in. Without one, this page only offers that sign-in.
  const [hasSession] = useState(() => getAuthToken() !== null)
  const [baseGroup, setBaseGroup] = useState(
    () => getSavedStudentConfig()?.group.split('/')[0] ?? '',
  )
  const [semiGroup, setSemiGroup] = useState(
    () => getSavedStudentConfig()?.group.split('/')[1] ?? '',
  )
  const [optionals, setOptionals] = useState<string[]>(
    () => getSavedStudentConfig()?.optionals ?? [],
  )
  const [retryCount, setRetryCount] = useState(0)
  const [optionalsState, setOptionalsState] = useState<OptionalsLoadState>({
    key: '',
    courses: [],
    error: '',
  })
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState('')
  // Anonymous elective insights are public, so they load before the student signs in. A failure only hides them.
  const [insights, setInsights] = useState<Record<string, ElectiveInsightData>>({})

  useEffect(() => {
    const controller = new AbortController()
    getElectiveInsights({ signal: controller.signal })
      .then((items) => {
        if (controller.signal.aborted) return
        setInsights(Object.fromEntries(items.map((item) => [item.subject, item])))
      })
      .catch(() => {
        // The insight strip is optional help; the course list still works without it.
      })
    return () => controller.abort()
  }, [])

  const groupQuery = isValidBaseGroup(baseGroup)
    ? semiGroup === '1' || semiGroup === '2'
      ? `${baseGroup}/${semiGroup}`
      : baseGroup
    : undefined
  const [debouncedGroupQuery, setDebouncedGroupQuery] = useState(groupQuery)

  useEffect(() => {
    const delay = groupQuery ? 250 : 0
    const timerId = window.setTimeout(() => setDebouncedGroupQuery(groupQuery), delay)
    return () => window.clearTimeout(timerId)
  }, [groupQuery])

  const isDebouncing = Boolean(groupQuery && debouncedGroupQuery !== groupQuery)
  const effectiveGroupQuery = !isDebouncing ? debouncedGroupQuery : undefined
  const requestKey = effectiveGroupQuery ? `${effectiveGroupQuery}:${retryCount}` : ''
  const hasValidGroup = Boolean(groupQuery)
  const isLoadingOptionals = hasValidGroup && (isDebouncing || optionalsState.key !== requestKey)
  const availableOptionals =
    hasValidGroup && !isDebouncing && optionalsState.key === requestKey
      ? optionalsState.courses
      : []
  const optionalsError =
    hasValidGroup && !isDebouncing && optionalsState.key === requestKey
      ? optionalsState.error
      : ''

  useEffect(() => {
    if (!effectiveGroupQuery) return
    const controller = new AbortController()

    getOptionalCourses({ group: effectiveGroupQuery, signal: controller.signal })
      .then((courses) => {
        if (controller.signal.aborted) return
        setOptionalsState({ key: requestKey, courses, error: '' })
        setOptionals((current) => current.filter((course) => courses.includes(course)))
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        setOptionalsState({
          key: requestKey,
          courses: [],
          error:
            err instanceof Error ? err.message : 'Could not load optional courses.',
        })
      })

    return () => {
      controller.abort()
    }
  }, [effectiveGroupQuery, requestKey])

  const toggleOptional = (course: string) => {
    setOptionals((current) =>
      current.includes(course)
        ? current.filter((selectedCourse) => selectedCourse !== course)
        : [...current, course],
    )
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError('')

    if (!isValidBaseGroup(baseGroup)) {
      setError('Enter a valid 3- or 4-digit base group, such as 933 or 1021.')
      return
    }

    if (semiGroup !== '1' && semiGroup !== '2') {
      setError('Choose a semi-group to continue.')
      return
    }

    const studentConfig = {
      group: `${baseGroup}/${semiGroup}`,
      optionals,
    }

    setIsSaving(true)
    try {
      await saveStudentConfig(STUDENT_CONFIG_ENDPOINT, studentConfig)
      onSaved(studentConfig)
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'We could not save your configuration. Please try again.',
      )
    } finally {
      setIsSaving(false)
    }
  }

  if (!hasSession) {
    return (
      <main className="config-page">
        <section className="config-card page-enter" aria-labelledby="config-title">
          <div className="page-back">
            <button className="secondary-button" onClick={onBack} type="button">
              ← Back
            </button>
          </div>
          <div className="eyebrow">Student sign in</div>
          <h1 id="config-title">Sign in to continue</h1>
          <MicrosoftSignIn intro="Sign in with your @stud.ubbcluj.ro account to load your schedule and record attendance." />
        </section>
      </main>
    )
  }

  return (
    <main className="config-page">
      <section className="config-card page-enter" aria-labelledby="config-title">
        <div className="page-back">
          <button className="secondary-button" onClick={onBack} type="button">
            ← Back
          </button>
        </div>
        <div className="eyebrow">Student setup</div>
        <h1 id="config-title">Tell us about your schedule</h1>
        <p className="intro">
          Choose your subgroup and electives so UniTrack can load your classes and record attendance.
        </p>

        <form onSubmit={handleSubmit}>
          <label htmlFor="base-group">Base Group</label>
          <input
            className="text-input"
            id="base-group"
            inputMode="numeric"
            maxLength={4}
            onChange={(event) => setBaseGroup(event.target.value.replace(/\D/g, ''))}
            placeholder="e.g. 933 or 1021"
            value={baseGroup}
          />

          <fieldset>
            <legend>Semi-Group</legend>
            <div className="semi-group-options">
              {['1', '2'].map((value) => (
                <label className={`radio-card ${semiGroup === value ? 'selected' : ''}`} key={value}>
                  <input
                    checked={semiGroup === value}
                    name="semi-group"
                    onChange={() => setSemiGroup(value)}
                    type="radio"
                    value={value}
                  />
                  <span>{value}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <fieldset>
            <legend>Optional Courses</legend>
            <p className="field-help">Select every elective you attend.</p>
            {!hasValidGroup ? (
              <p className="field-help">
                Enter a valid group (e.g. 933 or 1021) to view optional courses.
              </p>
            ) : isLoadingOptionals ? (
              <p className="field-help">Loading optional courses…</p>
            ) : optionalsError ? (
              <div className="optionals-error">
                <p className="error-message" role="alert">
                  {optionalsError}
                </p>
                <button
                  className="secondary-button"
                  onClick={() => setRetryCount((c) => c + 1)}
                  type="button"
                >
                  Retry loading courses
                </button>
              </div>
            ) : availableOptionals.length === 0 ? (
              <p className="field-help">No optional courses available for this group.</p>
            ) : (
              <div className="course-list">
                {availableOptionals.map((course) => (
                  <div className="course-option" key={course}>
                    <label className="checkbox-row">
                      <input
                        checked={optionals.includes(course)}
                        onChange={() => toggleOptional(course)}
                        type="checkbox"
                      />
                      <span>{course}</span>
                    </label>
                    <ElectiveInsight insight={insights[course]} />
                  </div>
                ))}
              </div>
            )}
          </fieldset>

          {error && <p className="error-message" role="alert">{error}</p>}
          <button className="primary-button" disabled={isSaving} type="submit">
            {isSaving ? 'Saving…' : 'Save and view my schedule'}
          </button>
        </form>
      </section>
    </main>
  )
}
