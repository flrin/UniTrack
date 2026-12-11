import { useEffect, useState } from 'react'
import { useResourceActions } from '../hooks/useResourceActions'
import { getClassResources } from '../services/resourceService'
import type { CourseResource } from '../types/resources'
import ResourceComposer from './ResourceComposer'
import ResourceItemList from './ResourceItemList'
import './Resources.css'

interface Props {
  classId: string
  title: string
  subtitle: string
  role: 'teacher' | 'student'
  onClose: () => void
}

/** Side drawer with the materials for one class date: the list, plus the form to add more. Closes on Escape. */
export default function ClassDetailDrawer({ classId, title, subtitle, role, onClose }: Props) {
  const [items, setItems] = useState<CourseResource[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const actions = useResourceActions(() => setReloadToken((prev) => prev + 1))

  useEffect(() => {
    let active = true
    setItems(null)
    setLoadError(null)
    getClassResources(classId)
      .then((list) => {
        if (active) setItems(list)
      })
      .catch((err: unknown) => {
        if (active) setLoadError(err instanceof Error ? err.message : String(err))
      })
    return () => {
      active = false
    }
  }, [classId, reloadToken])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const error = loadError ?? actions.actionError

  return (
    <div className="drawer-backdrop" onClick={onClose} role="presentation">
      <aside
        aria-label={`Materials for ${title}`}
        aria-modal="true"
        className="class-drawer"
        onClick={(event) => event.stopPropagation()}
        role="dialog"
      >
        <header className="class-drawer-header">
          <div>
            <h2>{title}</h2>
            <p className="intro">{subtitle}</p>
          </div>
          <button aria-label="Close materials" className="secondary-button" onClick={onClose} type="button">
            Close
          </button>
        </header>

        <h3 className="resource-heading">Class attachments &amp; notes</h3>
        <ResourceComposer classId={classId} onCreated={() => setReloadToken((prev) => prev + 1)} role={role} />

        {error && <p className="teams-panel-error" role="alert">{error}</p>}
        {items === null && !loadError && <p className="intro">Loading materials…</p>}
        {items !== null && (
          <ResourceItemList
            busyId={actions.busyId}
            emptyText="No materials for this class yet."
            items={items}
            onDelete={(item) => void actions.remove(item)}
            onOpenFile={actions.openFile}
            onPin={(item, pinned) => void actions.pin(item, pinned)}
            onVerify={(item, verified) => void actions.verify(item, verified)}
          />
        )}
      </aside>
    </div>
  )
}
