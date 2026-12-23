import { useEffect, type Dispatch, type SetStateAction } from 'react'

/** The in-app updater's toast state: available (offer download), downloading (percent), or ready to restart. */
export interface UpdateReadyState {
  open: boolean
  available?: boolean
  version?: string
  notes?: string
  percent?: number
}

/** A failed download closes the progress toast; Settings reports the error. A ready or offered update stays. */
export function afterUpdateError(prev: UpdateReadyState): UpdateReadyState {
  return !prev.available && !prev.version && prev.percent != null ? { open: false } : prev
}

/** Mirrors main's updater events into App's `updateReady` state. */
export function useUpdateReadySubscription(setUpdateReady: Dispatch<SetStateAction<UpdateReadyState>>): void {
  useEffect(() => {
    const offAvailable = window.toto.onUpdateAvailable?.((d) =>
      setUpdateReady((prev) =>
        // Never downgrade a ready-to-install or actively downloading toast back to "available".
        prev.open && !prev.available && (prev.version || prev.percent != null)
          ? prev
          : { open: true, available: true, version: d?.version, notes: d?.notes }
      )
    )
    const offReady = window.toto.onUpdateReady((d) =>
      setUpdateReady({ open: true, available: false, version: d?.version, notes: d?.notes })
    )
    // Show a "Downloading… X%" state while the update downloads; once it's ready (version set & !available), keep that.
    const offProgress = window.toto.onUpdateProgress((d) =>
      setUpdateReady((prev) =>
        prev.version && !prev.available ? prev : { open: true, available: false, percent: d?.percent }
      )
    )
    const offError = window.toto.onUpdateError?.(() => setUpdateReady(afterUpdateError))
    return () => {
      offError?.()
      offAvailable?.()
      offReady()
      offProgress()
    }
  }, [])
}
