import { useState } from 'react'
import { deleteResource, openResourceFile, setResourceVerification } from '../services/resourceService'
import { confirmAction } from '../platform/dialogs'
import type { CourseResource, StoredFile } from '../types/resources'

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** Verify, pin, delete, and open actions shared by the class drawer and the library. `onChanged` reloads the list. */
export function useResourceActions(onChanged: () => void) {
  const [busyId, setBusyId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const runChange = async (item: CourseResource, work: () => Promise<unknown>) => {
    setBusyId(item.id)
    setActionError(null)
    try {
      await work()
      onChanged()
    } catch (err) {
      setActionError(errorMessage(err))
    } finally {
      setBusyId(null)
    }
  }

  return {
    busyId,
    actionError,
    openFile: (file: StoredFile) => {
      setActionError(null)
      openResourceFile(file).catch((err: unknown) => setActionError(errorMessage(err)))
    },
    verify: (item: CourseResource, verified: boolean) =>
      runChange(item, () =>
        setResourceVerification(item.id, { is_teacher_verified: verified, is_pinned: item.is_pinned }),
      ),
    pin: (item: CourseResource, pinned: boolean) =>
      runChange(item, () =>
        setResourceVerification(item.id, { is_teacher_verified: item.is_teacher_verified, is_pinned: pinned }),
      ),
    remove: async (item: CourseResource) => {
      if (!(await confirmAction(`Delete "${item.title}"? Its file is removed too unless another item uses it.`))) {
        return
      }
      await runChange(item, () => deleteResource(item.id))
    },
  }
}
