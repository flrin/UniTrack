import { useEffect, useState } from 'react'
import { useResourceActions } from '../hooks/useResourceActions'
import { getSubjectResources } from '../services/resourceService'
import type { CourseResource, ResourceLibraryFilter } from '../types/resources'
import { RESOURCE_TYPE_LABELS } from '../types/resources'
import { resourceTypesFor } from '../utils/resources'
import ResourceItemList from './ResourceItemList'
import './Resources.css'

interface Props {
  subjects: readonly string[]
  role: 'teacher' | 'student'
}

const SEARCH_DEBOUNCE_MS = 300

/** Subject-wide library: every class of one subject, newest class date first, with filters. */
export default function ResourceLibraryPanel({ subjects, role }: Props) {
  const [subject, setSubject] = useState(subjects[0] ?? '')
  const [filter, setFilter] = useState<ResourceLibraryFilter>({ resourceType: 'all', verifiedOnly: false, search: '' })
  const [searchInput, setSearchInput] = useState('')
  const [items, setItems] = useState<CourseResource[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const actions = useResourceActions(() => setReloadToken((prev) => prev + 1))

  const activeSubject = subjects.includes(subject) ? subject : (subjects[0] ?? '')

  useEffect(() => {
    const timer = setTimeout(() => {
      setFilter((prev) => (prev.search === searchInput ? prev : { ...prev, search: searchInput }))
    }, SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [searchInput])

  useEffect(() => {
    if (!activeSubject) {
      setItems([])
      return
    }
    let active = true
    setItems(null)
    setLoadError(null)
    getSubjectResources(activeSubject, filter)
      .then((list) => {
        if (active) setItems(list)
      })
      .catch((err: unknown) => {
        if (active) setLoadError(err instanceof Error ? err.message : String(err))
      })
    return () => {
      active = false
    }
  }, [activeSubject, filter, reloadToken])

  if (subjects.length === 0) {
    return (
      <section className="dashboard-card resource-library">
        <h2>Resource library</h2>
        <p className="schedule-empty">Subjects appear here once your classes are loaded.</p>
      </section>
    )
  }

  const error = loadError ?? actions.actionError

  return (
    <section className="dashboard-card resource-library">
      <h2>Resource library</h2>
      <p className="intro">Materials for every class of a subject, newest class first. Teacher-verified notes are marked.</p>

      <div className="resource-filters">
        <label className="resource-field">
          <span>Subject</span>
          <select onChange={(event) => setSubject(event.target.value)} value={activeSubject}>
            {subjects.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className="resource-field">
          <span>Type</span>
          <select
            onChange={(event) =>
              setFilter((prev) => ({ ...prev, resourceType: event.target.value as ResourceLibraryFilter['resourceType'] }))
            }
            value={filter.resourceType}
          >
            <option value="all">All types</option>
            {resourceTypesFor('teacher').map((type) => (
              <option key={type} value={type}>
                {RESOURCE_TYPE_LABELS[type]}
              </option>
            ))}
          </select>
        </label>
        <label className="resource-field">
          <span>Search</span>
          <input
            onChange={(event) => setSearchInput(event.target.value)}
            placeholder="Title, description, or author"
            type="search"
            value={searchInput}
          />
        </label>
        <label className="resource-checkbox">
          <input
            checked={filter.verifiedOnly}
            onChange={(event) => setFilter((prev) => ({ ...prev, verifiedOnly: event.target.checked }))}
            type="checkbox"
          />
          <span>Verified only</span>
        </label>
      </div>

      {error && <p className="teams-panel-error" role="alert">{error}</p>}
      {items === null && !loadError && <p className="intro">Loading the library…</p>}
      {items !== null && (
        <ResourceItemList
          busyId={actions.busyId}
          emptyText="Nothing matches these filters."
          groupByDay
          items={items}
          onDelete={(item) => void actions.remove(item)}
          onOpenFile={actions.openFile}
          onPin={role === 'teacher' ? (item, pinned) => void actions.pin(item, pinned) : undefined}
          onVerify={role === 'teacher' ? (item, verified) => void actions.verify(item, verified) : undefined}
        />
      )}
    </section>
  )
}
