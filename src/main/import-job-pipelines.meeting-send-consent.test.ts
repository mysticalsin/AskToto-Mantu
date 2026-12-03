import { describe, expect, it, vi } from 'vitest'
import { finalizeImportJob, type ImportJobPipelineHost } from './import-job-pipelines'
import type { ImportJob } from './import-job-types'

const CREATED_AT = 1_700_000_000_000
const POSIX_SAVED = '/Users/qa/Meetings/imported/notes.md'
const WIN_SAVED = 'C:\\Meetings\\notes.md'
const CONSENT_ID = 'notes.md'

function harness(opts?: {
  savedFile?: string
  meetingSendAgreed?: (id: string) => boolean
  onMeetingSendNeeded?: (id: string) => void
}) {
  const job = {
    jobId: 'job-1',
    title: 'Synthetic',
    lines: [],
    sourceMtimeMs: 1,
    createdAt: CREATED_AT,
    state: 'saving'
  } as unknown as ImportJob
  const savedFile = opts?.savedFile ?? POSIX_SAVED
  const saveMeeting = vi.fn(async (_meeting: unknown, beforeReplace?: () => void) => {
    beforeReplace?.()
    return savedFile
  })
  const enqueueIngest = vi.fn()
  const meetingSendAgreed = opts?.meetingSendAgreed
  const onMeetingSendNeeded = opts?.onMeetingSendNeeded
  const host = {
    deps: {
      saveMeeting,
      updateRecap: vi.fn(),
      generateRecap: vi.fn(async () => ''),
      enqueueIngest,
      ...(meetingSendAgreed ? { meetingSendAgreed } : {}),
      ...(onMeetingSendNeeded ? { onMeetingSendNeeded } : {})
    },
    copy: (value: unknown) => value,
    persist: vi.fn(async () => undefined),
    assertRetentionAllowed: () => undefined,
    assertJobWriteAllowed: () => undefined,
    stopIfPolicyHeld: async () => false,
    abandonIfCancelled: async () => false,
    removeCheckpoint: async () => undefined,
    isCurrentJob: () => false,
    activeJobIds: new Set<string>(),
    fail: vi.fn(async () => undefined),
    holdForPolicy: vi.fn(async () => undefined)
  } as unknown as ImportJobPipelineHost
  return { job, host, saveMeeting, enqueueIngest, meetingSendAgreed, onMeetingSendNeeded, savedFile }
}

describe('finalizeImportJob meeting-send ingest gate', () => {
  it('skips brain ingest and asks for Agree when meetingSendAgreed is false', async () => {
    const meetingSendAgreed = vi.fn(() => false)
    const onMeetingSendNeeded = vi.fn()
    const { job, host, saveMeeting, enqueueIngest, savedFile } = harness({
      meetingSendAgreed,
      onMeetingSendNeeded
    })
    await finalizeImportJob(host, job)
    expect(saveMeeting).toHaveBeenCalledTimes(1)
    expect(job.file).toBe(savedFile)
    expect(job.state).toBe('done')
    expect(enqueueIngest).not.toHaveBeenCalled()
    expect(meetingSendAgreed).toHaveBeenCalledWith(CONSENT_ID)
    expect(meetingSendAgreed).not.toHaveBeenCalledWith(savedFile)
    expect(onMeetingSendNeeded).toHaveBeenCalledTimes(1)
    expect(onMeetingSendNeeded).toHaveBeenCalledWith(CONSENT_ID)
  })

  it('enqueues brain ingest when meetingSendAgreed is true', async () => {
    const meetingSendAgreed = vi.fn(() => true)
    const onMeetingSendNeeded = vi.fn()
    const { job, host, enqueueIngest, savedFile } = harness({
      meetingSendAgreed,
      onMeetingSendNeeded
    })
    await finalizeImportJob(host, job)
    expect(job.state).toBe('done')
    expect(meetingSendAgreed).toHaveBeenCalledWith(CONSENT_ID)
    expect(enqueueIngest).toHaveBeenCalledTimes(1)
    expect(enqueueIngest).toHaveBeenCalledWith(savedFile, undefined, expect.any(Function))
    expect(onMeetingSendNeeded).not.toHaveBeenCalled()
  })

  it('uses the Windows basename as the consent id', async () => {
    const meetingSendAgreed = vi.fn(() => false)
    const onMeetingSendNeeded = vi.fn()
    const { job, host, enqueueIngest, savedFile } = harness({
      savedFile: WIN_SAVED,
      meetingSendAgreed,
      onMeetingSendNeeded
    })
    await finalizeImportJob(host, job)
    expect(job.file).toBe(savedFile)
    expect(job.state).toBe('done')
    expect(meetingSendAgreed).toHaveBeenCalledWith(CONSENT_ID)
    expect(meetingSendAgreed).not.toHaveBeenCalledWith(savedFile)
    expect(onMeetingSendNeeded).toHaveBeenCalledWith(CONSENT_ID)
    expect(enqueueIngest).not.toHaveBeenCalled()
  })

  it('still enqueues ingest when meetingSendAgreed is omitted', async () => {
    const { job, host, enqueueIngest, savedFile } = harness()
    await finalizeImportJob(host, job)
    expect(job.state).toBe('done')
    expect(enqueueIngest).toHaveBeenCalledTimes(1)
    expect(enqueueIngest).toHaveBeenCalledWith(savedFile, undefined, expect.any(Function))
  })
})
