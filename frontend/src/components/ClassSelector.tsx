import { useEffect, useRef } from 'react'
import type { TeacherClass } from '../types/teacher'
import {
  findCurrentClass,
  isClassOngoing,
  isClassPast,
} from '../utils/scheduleTime'
import './ClassSelector.css'

interface Props {
  classes: TeacherClass[]
  selectedId: string
  onSelect: (id: string) => void
  now?: Date
  jumpTrigger?: number
}

function ClassSelector({ classes, selectedId, onSelect, now, jumpTrigger }: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const itemRefs = useRef<Map<string, HTMLButtonElement>>(new Map())
  const hasInitialScrolledRef = useRef(false)

  const currentTime = now || new Date()
  const currentClass = findCurrentClass(classes, currentTime)

  const scrollToClass = (id: string, behavior: ScrollBehavior = 'smooth') => {
    const container = containerRef.current
    if (!container) return
    const itemEl = itemRefs.current.get(id)
    if (!itemEl) return

    const containerRect = container.getBoundingClientRect()
    const itemRect = itemEl.getBoundingClientRect()

    if (containerRect.height === 0 || itemRect.height === 0) return

    // Calculate how far the item center is from the container center in viewport pixels
    const itemCenter = itemRect.top + itemRect.height / 2
    const containerCenter = containerRect.top + containerRect.height / 2
    const delta = itemCenter - containerCenter

    // Target scroll position: adjust current scrollTop by delta to center the item
    const targetScrollTop = container.scrollTop + delta

    container.scrollTo({
      top: Math.max(0, Math.round(targetScrollTop)),
      behavior,
    })
  }

  // Auto-scroll when selectedId or jumpTrigger changes
  useEffect(() => {
    if (!selectedId) return
    const behavior: ScrollBehavior = hasInitialScrolledRef.current ? 'smooth' : 'auto'
    const rafId = requestAnimationFrame(() => {
      scrollToClass(selectedId, behavior)
      hasInitialScrolledRef.current = true
    })
    return () => cancelAnimationFrame(rafId)
  }, [selectedId, jumpTrigger])

  const handleJumpToCurrent = () => {
    if (!currentClass) return
    if (selectedId === currentClass.id) {
      // Already selected, re-center smoothly
      scrollToClass(currentClass.id, 'smooth')
    } else {
      // Select it; the useEffect will trigger smooth centering
      onSelect(currentClass.id)
    }
  }

  return (
    <div className="class-selector-wrapper">
      <div className="class-selector-toolbar">
        <span className="class-schedule-info">
          {classes.length} {classes.length === 1 ? 'class' : 'classes'} scheduled
        </span>
        {currentClass && (
          <button
            type="button"
            className="jump-to-current-btn"
            onClick={handleJumpToCurrent}
            title={`Jump to ${currentClass.subject}`}
          >
            ⏱ Jump to current class
          </button>
        )}
      </div>

      <div
        ref={containerRef}
        className="class-list"
        role="region"
        aria-label="Classes schedule"
      >
        {classes.map((item) => {
          const isSelected = item.id === selectedId
          const isPast = isClassPast(item, currentTime)
          const isOngoing = isClassOngoing(item, currentTime)

          const isCourse =
            item.class_type?.toLowerCase() === 'curs' ||
            item.class_type?.toLowerCase() === 'course' ||
            item.class_type?.toLowerCase() === 'lecture'
          const groupLabel =
            isCourse || /^[A-Za-z]+\d+$/i.test(item.group.trim())
              ? item.group
              : `Group ${item.group}`

          const itemClasses = ['class-item']
          if (isSelected) itemClasses.push('active')
          if (isPast) itemClasses.push('past')
          if (isOngoing) itemClasses.push('ongoing')

          return (
            <button
              key={item.id}
              ref={(el) => {
                if (el) itemRefs.current.set(item.id, el)
                else itemRefs.current.delete(item.id)
              }}
              type="button"
              className={itemClasses.join(' ')}
              onClick={() => onSelect(item.id)}
            >
              <div className="class-item-header">
                <strong>{item.subject}</strong>
                {isOngoing && <span className="class-badge ongoing-badge">Live</span>}
                {isPast && <span className="class-badge past-badge">Finished</span>}
              </div>
              <span>
                {item.time} · {groupLabel}
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

export default ClassSelector
