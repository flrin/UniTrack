import { useCallback, useEffect, useState } from 'react'
import { getRoster } from '../services/teacherService'
import type { RosterStudent } from '../types/roster'

export interface RosterPollingResult extends Array<RosterStudent> {
  students: RosterStudent[]
  refresh: () => Promise<void>
}

export function useRosterPolling(classId: string | null, pollInterval = 10000) {
  const [students, setStudents] = useState<RosterStudent[]>([])

  const refresh = useCallback(async () => {
    if (!classId) return
    try {
      const roster = await getRoster(classId)
      setStudents(roster)
    } catch (error) {
      console.error('Failed to refresh roster:', error)
    }
  }, [classId])

  useEffect(() => {
    if (!classId) {
      setStudents([])
      return
    }

    let stopped = false
    let timer: number

    async function load() {
      try {
        const roster = await getRoster(classId!)
        if (!stopped) setStudents(roster)
      } catch (error) {
        console.error('Failed to poll roster:', error)
      }
      if (!stopped) timer = window.setTimeout(load, pollInterval)
    }

    load()

    return () => {
      stopped = true
      window.clearTimeout(timer)
    }
  }, [classId, pollInterval])

  const result = [...students] as RosterPollingResult
  result.students = students
  result.refresh = refresh

  return result
}
