import type { CourseResource, StoredFile } from '../types/resources'
import { RESOURCE_TYPE_LABELS } from '../types/resources'
import { formatFileSize, groupByDate, resourceBadges } from '../utils/resources'
import './Resources.css'

export interface ResourceItemListProps {
  items: readonly CourseResource[]
  /** Adds a heading per class date. Used by the library. */
  groupByDay?: boolean
  busyId?: string | null
  emptyText?: string
  onOpenFile: (file: StoredFile) => void
  onVerify?: (item: CourseResource, verified: boolean) => void
  onPin?: (item: CourseResource, pinned: boolean) => void
  onDelete?: (item: CourseResource) => void
}

function ResourceRow({
  item,
  busy,
  onOpenFile,
  onVerify,
  onPin,
  onDelete,
}: {
  item: CourseResource
  busy: boolean
  onOpenFile: (file: StoredFile) => void
  onVerify?: (item: CourseResource, verified: boolean) => void
  onPin?: (item: CourseResource, pinned: boolean) => void
  onDelete?: (item: CourseResource) => void
}) {
  const badges = resourceBadges(item)
  const file = item.file
  const showVerify = item.can_verify && item.author_role === 'student' && onVerify !== undefined
  const showPin = item.can_verify && onPin !== undefined
  const showDelete = item.can_manage && onDelete !== undefined

  return (
    <li className="resource-row">
      <div className="resource-row-head">
        <span className="resource-type">{RESOURCE_TYPE_LABELS[item.resource_type]}</span>
        <span className="resource-title">{item.title}</span>
      </div>
      <div className="resource-meta">
        {item.author_name}
        {item.session_time ? ` · ${item.session_time}` : ''}
        {item.class_type ? ` · ${item.class_type}` : ''}
      </div>
      {badges.length > 0 && (
        <div className="resource-badges">
          {badges.map((badge) => (
            <span className={`resource-badge resource-badge--${badge.key}`} key={badge.key}>
              {badge.label}
            </span>
          ))}
        </div>
      )}
      {item.description && <p className="resource-description">{item.description}</p>}
      <div className="resource-links">
        {file && (
          <button className="resource-file-button" onClick={() => onOpenFile(file)} type="button">
            {file.filename} ({formatFileSize(file.size_bytes)})
          </button>
        )}
        {item.external_url && (
          <a href={item.external_url} rel="noreferrer" target="_blank">
            Open link ↗
          </a>
        )}
      </div>
      {(showVerify || showPin || showDelete) && (
        <div className="resource-actions">
          {showVerify && (
            <button
              className="secondary-button"
              disabled={busy}
              onClick={() => onVerify?.(item, !item.is_teacher_verified)}
              type="button"
            >
              {item.is_teacher_verified ? 'Unverify' : 'Verify'}
            </button>
          )}
          {showPin && (
            <button
              className="secondary-button"
              disabled={busy}
              onClick={() => onPin?.(item, !item.is_pinned)}
              type="button"
            >
              {item.is_pinned ? 'Unpin' : 'Pin'}
            </button>
          )}
          {showDelete && (
            <button className="secondary-button" disabled={busy} onClick={() => onDelete?.(item)} type="button">
              Delete
            </button>
          )}
        </div>
      )}
    </li>
  )
}

/** Presentational list of class materials. Actions appear only where the item's permission flags allow them. */
export default function ResourceItemList({
  items,
  groupByDay = false,
  busyId = null,
  emptyText = 'No materials yet.',
  onOpenFile,
  onVerify,
  onPin,
  onDelete,
}: ResourceItemListProps) {
  if (items.length === 0) {
    return <p className="intro">{emptyText}</p>
  }

  const renderRows = (rows: readonly CourseResource[]) => (
    <ul className="resource-list">
      {rows.map((item) => (
        <ResourceRow
          busy={busyId === item.id}
          item={item}
          key={item.id}
          onDelete={onDelete}
          onOpenFile={onOpenFile}
          onPin={onPin}
          onVerify={onVerify}
        />
      ))}
    </ul>
  )

  if (!groupByDay) return renderRows(items)

  return (
    <div className="resource-groups">
      {groupByDate(items).map((group) => (
        <section className="resource-group" key={group.key}>
          <h4 className="resource-group-heading">{group.label}</h4>
          {renderRows(group.items)}
        </section>
      ))}
    </div>
  )
}
