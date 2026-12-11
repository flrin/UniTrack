import type { BroadcastItem } from '../types/broadcast'
import { broadcastHeadline, broadcastTone, formatBroadcastTime } from '../utils/broadcasts'
import TeamsChannelBadge from './TeamsChannelBadge'
import './Broadcasts.css'

/** Student-side list of teacher broadcasts from the last 7 days. Renders nothing when there are none. */
export default function BroadcastFeed({ items }: { items: readonly BroadcastItem[] }) {
  if (items.length === 0) return null

  return (
    <section aria-label="Teacher announcements" className="broadcast-feed">
      <h3 className="broadcast-heading">Teacher announcements</h3>
      <ul className="broadcast-list">
        {items.map((item) => (
          <li className="broadcast-row" key={item.id}>
            <div className="broadcast-row-main">
              <div className="broadcast-row-head">
                <span className={`broadcast-badge broadcast-badge--${broadcastTone(item)}`}>
                  {broadcastHeadline(item)}
                </span>
                {item.subject && <span className="broadcast-subject">{item.subject}</span>}
              </div>
              <p className="broadcast-message">{item.message}</p>
              <span className="broadcast-meta">{formatBroadcastTime(item.created_at)}</span>
              {item.teams && <TeamsChannelBadge teams={item.teams} />}
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}
