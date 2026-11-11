import { describe, expect, it } from 'vitest'
import type { AsrAssetsStatus, ImportAssetsProgress } from '@shared/ipc'
import { nextAsrStatusFromPoll, nextAsrStatusFromPush } from './onboarding-setup-rows'

const READY: AsrAssetsStatus = { status: 'ready', progress: 1, label: 'Ready', ready: true }
const DOWNLOADING: AsrAssetsStatus = { status: 'downloading', progress: 0.4, label: 'Downloading', ready: false }
const ERRORED: AsrAssetsStatus = { status: 'error', progress: 0, label: 'Failed', error: 'Failed', ready: false }
const pushOf = (s: AsrAssetsStatus): ImportAssetsProgress => ({
  status: s.status,
  progress: s.progress,
  label: s.label
})

describe('onboarding ASR status: newest wins, but never regress from ready', () => {
  it('a late downloading push after ready does not flip onboarding back from ready', () => {
    expect(nextAsrStatusFromPush(READY, pushOf(DOWNLOADING))).toEqual(READY)
  })

  it('a late idle or error push after ready does not flip onboarding back from ready', () => {
    expect(nextAsrStatusFromPush(READY, { status: 'idle', progress: 0, label: '' })).toEqual(READY)
    expect(nextAsrStatusFromPush(READY, pushOf(ERRORED))).toEqual(READY)
  })

  it('progress pushes before ready are applied, and a ready push lands', () => {
    expect(nextAsrStatusFromPush(DOWNLOADING, { ...pushOf(DOWNLOADING), progress: 0.7 }).progress).toBe(0.7)
    expect(nextAsrStatusFromPush(DOWNLOADING, pushOf(READY))).toMatchObject({ status: 'ready', ready: true })
  })

  it('a push after error is applied so a retry can show progress', () => {
    expect(nextAsrStatusFromPush(ERRORED, pushOf(DOWNLOADING))).toMatchObject({ status: 'downloading' })
  })

  it('the poll path keeps ready and error terminal exactly as before', () => {
    expect(nextAsrStatusFromPoll(READY, DOWNLOADING)).toEqual(READY)
    expect(nextAsrStatusFromPoll(ERRORED, DOWNLOADING)).toEqual(ERRORED)
    expect(nextAsrStatusFromPoll(DOWNLOADING, READY)).toEqual(READY)
  })
})
