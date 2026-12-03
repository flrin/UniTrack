import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { createTestViteServer } from './helpers/testServer.mjs'

let server
let commute
let teacherSchedule

const classAt = (id, startIso) => ({ id, class_id: id, subject: 'Subject', group: '933/1', time: '', start_time: startIso })

describe('Teacher schedule shows only today', () => {
  before(async () => {
    server = await createTestViteServer()
    commute = await server.ssrLoadModule('/src/utils/commute.ts')
    teacherSchedule = await server.ssrLoadModule('/src/utils/teacherSchedule.ts')
  })

  after(async () => {
    await server.close()
  })

  it('uses the campus calendar day, not the UTC day', () => {
    // 22:39 UTC on 3 Dec is 00:39 on 4 Dec in Bucharest (UTC+2 in winter).
    assert.equal(commute.campusTodayKey(new Date('2026-12-03T22:39:00Z')), '2026-12-04')
    assert.equal(commute.campusTodayKey(new Date('2026-12-03T10:00:00Z')), '2026-12-03')
  })

  it('keeps only the sessions that start on today', () => {
    const now = new Date('2026-12-03T10:00:00Z')
    const items = [
      classAt('today-morning', '2026-12-03T08:00:00Z'), // 10:00 in Bucharest
      classAt('next-week', '2026-12-10T08:00:00Z'),
      classAt('last-week', '2026-11-26T08:00:00Z'),
      classAt('after-midnight', '2026-12-03T22:30:00Z'), // 00:30 on 4 Dec in Bucharest
      classAt('no-start', undefined),
      classAt('bad-start', 'not-a-date'),
    ]
    assert.deepEqual(
      teacherSchedule.todayTeacherClasses(items, now).map((item) => item.id),
      ['today-morning'],
    )
  })

  it('returns an empty list when nothing starts today', () => {
    const now = new Date('2026-12-03T10:00:00Z')
    assert.deepEqual(teacherSchedule.todayTeacherClasses([classAt('next-week', '2026-12-10T08:00:00Z')], now), [])
  })
})
