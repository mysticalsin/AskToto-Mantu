import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react'
import type { ImportAssetsProgress, ImportJobView, ImportAudioPickResult } from '@shared/ipc'
import {
  DROP_CHECK_NOTICE,
  PICKER_CANCELLED_NOTICE,
  PICKER_OPEN_NOTICE,
  isImportDropFile,
  pickedFiles,
  skippedImportMessage,
  unstartedImportMessage
} from './import-queue'
import { onImportCommandError } from './import-command-error'
import { ipcErrorMessage } from '../lib/save-failure'

const SUMMARY_ONLY_IMPORT_NOTICE =
  'Recording import currently requires retaining a full transcript. Your organization’s summary-only policy prevents import. Your original recording is unchanged.'

export function useImportQueue(refreshList: () => void) {
  const [jobs, setJobs] = useState<ImportJobView[]>([])
  const [policyBlocked, setPolicyBlocked] = useState(false)
  const [policyHeldJobIds, setPolicyHeldJobIds] = useState<string[]>([])
  const [inventoryOverflow, setInventoryOverflow] = useState(false)
  const [policyHoldOverflow, setPolicyHoldOverflow] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [assets, setAssets] = useState<ImportAssetsProgress | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [busy, setBusy] = useState(false)
  const picking = useRef(false)

  const upsertJob = useCallback((job: ImportJobView): void => {
    setJobs((current) => [job, ...current.filter((existing) => existing.jobId !== job.jobId)])
  }, [])

  useEffect(() => onImportCommandError(setError), [])

  useEffect(() => {
    let stale = false
    let snapshotRequest = 0
    const refreshSnapshot = (): void => {
      const request = ++snapshotRequest
      window.toto
        .importJobsList()
        .then((snapshot) => {
          if (stale || request !== snapshotRequest) return
          const heldViews: ImportJobView[] = snapshot.heldJobIds.map((jobId) => ({
            jobId,
            title: 'Saved import',
            state: 'policy-held',
            // While the policy blocks imports Resume is off, so no row asks for it.
            restartHeld: !snapshot.policyBlocked && !snapshot.policyHeldJobIds.includes(jobId),
            cursor: 0,
            totalChunks: 0,
            pct: null,
            createdAt: 0,
            updatedAt: 0
          }))
          setJobs([
            ...snapshot.jobs,
            ...heldViews.filter((held) => !snapshot.jobs.some((job) => job.jobId === held.jobId))
          ])
          setPolicyBlocked(snapshot.policyBlocked)
          setPolicyHeldJobIds(snapshot.policyHeldJobIds)
          setInventoryOverflow(snapshot.inventoryOverflow)
          setPolicyHoldOverflow(snapshot.policyHoldOverflow)
          if (snapshot.policyBlocked) setError(null)
        })
        .catch(() => {})
    }
    refreshSnapshot()
    const unsub = window.toto.onImportAudioProgress(({ job }) => {
      if (stale || policyBlocked) return
      upsertJob(job)
      if (job.state === 'done') refreshList()
    })
    const unsubAssets = window.toto.onImportAssetsProgress((progress) => {
      if (!stale) setAssets(progress)
    })
    const unsubSettings = window.toto.onSettingsChanged(refreshSnapshot)
    return () => {
      stale = true
      unsub()
      unsubAssets()
      unsubSettings()
    }
  }, [policyBlocked, refreshList, upsertJob])

  const startPickedImports = useCallback(
    async (picked: ImportAudioPickResult): Promise<void> => {
      if (policyBlocked) {
        setError(SUMMARY_ONLY_IMPORT_NOTICE)
        return
      }
      const files = pickedFiles(picked)
      const skip = skippedImportMessage(picked)
      if (skip) setError(skip)
      if (!files.length) {
        if (!skip) setError(picked.error || 'Could not prepare the selected recordings.')
        return
      }
      try {
        const started = await window.toto.importAudioStartBatch(files.map((file) => file.token))
        for (const job of started) upsertJob(job)
        const dropped = unstartedImportMessage(files.length, started.length)
        if (dropped) setError(dropped)
      } catch (caught) {
        setError(ipcErrorMessage(caught, 'Could not start the imports.'))
      }
    },
    [policyBlocked, upsertJob]
  )

  const importAudio = useCallback(async (): Promise<void> => {
    if (picking.current) return
    setError(null)
    if (policyBlocked) {
      setError(SUMMARY_ONLY_IMPORT_NOTICE)
      return
    }
    picking.current = true
    setBusy(true)
    setNotice(PICKER_OPEN_NOTICE)
    try {
      const picked = await window.toto.importAudioPick()
      if (picked.cancelled) {
        setNotice(PICKER_CANCELLED_NOTICE)
        return
      }
      setNotice(null)
      await startPickedImports(picked)
    } catch (caught) {
      setNotice(null)
      setError(ipcErrorMessage(caught, 'Could not open the file picker.'))
    } finally {
      picking.current = false
      setBusy(false)
    }
  }, [policyBlocked, startPickedImports])

  const onDragOver = useCallback((event: DragEvent): void => {
    if (![...event.dataTransfer.types].includes('Files')) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    setDragOver(true)
  }, [])

  const onDragLeave = useCallback((event: DragEvent): void => {
    if (event.currentTarget.contains(event.relatedTarget as Node)) return
    setDragOver(false)
  }, [])

  const onDrop = useCallback(
    async (event: DragEvent): Promise<void> => {
      event.preventDefault()
      setDragOver(false)
      if (policyBlocked) {
        setError(SUMMARY_ONLY_IMPORT_NOTICE)
        return
      }
      const files = [...event.dataTransfer.files].filter(isImportDropFile)
      if (!files.length) {
        setError('Drop audio or video recordings to import them.')
        return
      }
      setError(null)
      setNotice(DROP_CHECK_NOTICE)
      try {
        const picked = await window.toto.importAudioDrop(files)
        setNotice(null)
        await startPickedImports(picked)
      } catch (caught) {
        setNotice(null)
        setError(ipcErrorMessage(caught, 'Could not import the dropped recordings.'))
      }
    },
    [policyBlocked, startPickedImports]
  )

  const cancel = useCallback((jobId: string): void => {
    void window.toto.importJobCancel(jobId).catch((caught) => {
      setError(ipcErrorMessage(caught, 'Could not cancel the import.'))
    })
  }, [])

  const resume = useCallback(
    (jobId: string): void => {
      void window.toto
        .importJobResume(jobId)
        .then(upsertJob)
        .catch((caught) => {
          setError(ipcErrorMessage(caught, 'Could not resume the import.'))
        })
    },
    [upsertJob]
  )

  const dismiss = useCallback((jobId: string): void => {
    void window.toto
      .importJobRemove(jobId)
      .then(() => setJobs((current) => current.filter((job) => job.jobId !== jobId)))
      .catch((caught) => {
        setError(ipcErrorMessage(caught, 'Could not dismiss the import.'))
      })
  }, [])

  return {
    jobs,
    policyBlocked,
    policyHeldJobIds,
    inventoryOverflow,
    policyHoldOverflow,
    error,
    notice,
    assets,
    dragOver,
    busy,
    importAudio,
    onDragOver,
    onDragLeave,
    onDrop,
    cancel,
    resume,
    dismiss
  }
}
