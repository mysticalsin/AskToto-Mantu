import { describe, expect, it } from 'vitest'
import {
  createSingleTransferWriter,
  initialModelProvisioningState,
  restoreModelProvisioning,
  transitionModelProvisioning,
  type ModelProvisioningEvent,
  type ModelProvisioningState
} from './model-provisioning'

const start = (verified = false) =>
  transitionModelProvisioning(initialModelProvisioningState, { type: 'appStarted', verified, disclosureShown: true })

const readyDiskAndLink = (offset = 0) => {
  let state: ModelProvisioningState = {
    kind: 'CheckingPreconditions',
    offset,
    bytes: offset,
    progress: offset,
    disk: null,
    online: null
  }
  const disk = transitionModelProvisioning(state, { type: 'diskChecked', enough: true })
  state = disk.state
  const online = transitionModelProvisioning(state, { type: 'networkChanged', online: true })
  return online
}

describe('model provisioning transitions', () => {
  it('appStarted on a verified pack is Ready and does not download', () => {
    const result = start(true)
    expect(result.state).toEqual({ kind: 'Ready' })
    expect(result.startDownload).toBe(false)
  })

  it('appStarted without files checks preconditions before any download', () => {
    const result = start(false)
    expect(result.state.kind).toBe('CheckingPreconditions')
    expect(result.startDownload).toBe(false)
  })

  it('does not download when disk is low', () => {
    const checking = start(false)
    const result = transitionModelProvisioning(checking.state, { type: 'diskChecked', enough: false })
    expect(result.state).toMatchObject({ kind: 'Paused', reason: 'lowDisk' })
    expect(result.startDownload).toBe(false)
  })

  it('a bad checksum never reaches Ready and asks to delete only the partial', () => {
    const downloading = readyDiskAndLink()
    expect(downloading.state.kind).toBe('Downloading')
    const verifying = transitionModelProvisioning(downloading.state, { type: 'downloadComplete' })
    expect(verifying.state.kind).toBe('Verifying')
    const bad = transitionModelProvisioning(verifying.state, { type: 'checksumBad' })
    expect(bad.state).toEqual({ kind: 'Failed', reason: 'checksum', retryable: true })
    expect(bad.deletePartial).toBe(true)
    expect(bad.startDownload).toBe(false)
    const ignored = transitionModelProvisioning(bad.state, { type: 'checksumOk' })
    expect(ignored.state.kind).toBe('Failed')
  })

  it('Paused offline resumes on networkChanged and keeps the offset', () => {
    const downloading = readyDiskAndLink()
    const chunk = transitionModelProvisioning(downloading.state, { type: 'chunkReceived', bytes: 40 })
    const paused = transitionModelProvisioning(chunk.state, { type: 'networkChanged', online: false })
    expect(paused.state).toMatchObject({ kind: 'Paused', reason: 'offline', offset: 40, bytes: 40 })
    expect(paused.startDownload).toBe(false)
    const back = transitionModelProvisioning(paused.state, { type: 'networkChanged', online: true })
    expect(back.startDownload).toBe(false)
    const again = transitionModelProvisioning(back.state, { type: 'diskChecked', enough: true })
    expect(again.state).toMatchObject({ kind: 'Downloading', offset: 40, bytes: 40 })
    expect(again.startDownload).toBe(true)
  })

  it('user pause stays paused until resume', () => {
    const downloading = readyDiskAndLink()
    const paused = transitionModelProvisioning(downloading.state, { type: 'pause' })
    expect(paused.state).toMatchObject({ kind: 'Paused', reason: 'userPaused' })
    const still = transitionModelProvisioning(paused.state, { type: 'networkChanged', online: true })
    expect(still.state).toMatchObject({ kind: 'Paused', reason: 'userPaused' })
    const resumed = transitionModelProvisioning(paused.state, { type: 'resume' })
    const downloadingAgain = transitionModelProvisioning(resumed.state, { type: 'diskChecked', enough: true })
    expect(downloadingAgain.startDownload).toBe(true)
  })

  it('checksumOk is the only way into Ready while a download is in progress', () => {
    const downloading = readyDiskAndLink()
    const verifying = transitionModelProvisioning(downloading.state, { type: 'downloadComplete' })
    const ready = transitionModelProvisioning(verifying.state, { type: 'checksumOk' })
    expect(ready.state).toEqual({ kind: 'Ready' })
    expect(ready.deletePartial).toBe(false)
    const later = transitionModelProvisioning(ready.state, { type: 'appStarted', verified: false })
    expect(later.state.kind).toBe('Verifying')
    expect(later.startDownload).toBe(false)
  })

  it('retry after a bad checksum starts a new attempt at offset 0', () => {
    const downloading = readyDiskAndLink()
    const verifying = transitionModelProvisioning(downloading.state, { type: 'downloadComplete' })
    const bad = transitionModelProvisioning(verifying.state, { type: 'checksumBad' })
    const retry = transitionModelProvisioning(bad.state, { type: 'retry' })
    const next = transitionModelProvisioning(retry.state, { type: 'diskChecked', enough: true })
    const online = transitionModelProvisioning(next.state, { type: 'networkChanged', online: true })
    expect(online.state).toMatchObject({ kind: 'Downloading', offset: 0, bytes: 0 })
  })

  it('restores a downloading attempt and resumes from the same offset', () => {
    const downloading = readyDiskAndLink()
    const chunk = transitionModelProvisioning(downloading.state, { type: 'chunkReceived', bytes: 25 })
    const restored = restoreModelProvisioning(JSON.parse(JSON.stringify(chunk.state)))
    expect(restored).toEqual(chunk.state)
    const restarted = transitionModelProvisioning(restored, { type: 'appStarted', verified: false })
    const disk = transitionModelProvisioning(restarted.state, { type: 'diskChecked', enough: true })
    const online = transitionModelProvisioning(disk.state, { type: 'networkChanged', online: true })
    expect(online.state).toMatchObject({ kind: 'Downloading', offset: 25 })
    expect(online.startDownload).toBe(true)
  })

  it('online flapping while downloading does not start another download', () => {
    let state = readyDiskAndLink().state
    for (let i = 0; i < 5; i++) {
      const still = transitionModelProvisioning(state, { type: 'networkChanged', online: true })
      expect(still.startDownload).toBe(false)
      expect(still.state.kind).toBe('Downloading')
      state = still.state
    }
    const offline = transitionModelProvisioning(state, { type: 'networkChanged', online: false })
    expect(offline.state).toMatchObject({ kind: 'Paused', reason: 'offline' })
    expect(offline.startDownload).toBe(false)
  })
})

describe('single transfer writer', () => {
  it('a second claim does not run the writer', () => {
    const writer = createSingleTransferWriter()
    let runs = 0
    expect(
      writer.claim('parakeet', () => {
        runs += 1
      })
    ).toBe(true)
    expect(
      writer.claim('parakeet', () => {
        runs += 1
      })
    ).toBe(false)
    expect(runs).toBe(1)
    writer.release('parakeet')
    expect(
      writer.claim('parakeet', () => {
        runs += 1
      })
    ).toBe(true)
    expect(runs).toBe(2)
  })
})

describe('model provisioning properties', () => {
  const random = (seed: number) => {
    let value = seed >>> 0
    return () => {
      value = (1664525 * value + 1013904223) >>> 0
      return value / 4294967296
    }
  }

  const eventFor = (roll: number): ModelProvisioningEvent => {
    if (roll < 0.1) return { type: 'appStarted', verified: roll < 0.02 }
    if (roll < 0.25) return { type: 'networkChanged', online: roll > 0.16 }
    if (roll < 0.4) return { type: 'diskChecked', enough: roll > 0.3 }
    if (roll < 0.55) return { type: 'chunkReceived', bytes: Math.floor(roll * 1000) }
    if (roll < 0.65) return { type: 'downloadComplete' }
    if (roll < 0.75) return { type: 'checksumOk' }
    if (roll < 0.82) return { type: 'checksumBad' }
    if (roll < 0.9) return { type: 'retry' }
    if (roll < 0.95) return { type: 'pause' }
    return { type: 'resume' }
  }

  it('keeps Ready verified, one download at a time, and monotonic progress', () => {
    for (let seed = 1; seed <= 40; seed++) {
      const next = random(seed)
      let state = initialModelProvisioningState
      let downloadOpen = false
      let verified = false
      let attemptBytes = 0
      for (let step = 0; step < 60; step++) {
        const event = eventFor(next())
        const before = state
        const result = transitionModelProvisioning(state, event)
        if (result.startDownload) {
          expect(downloadOpen).toBe(false)
          downloadOpen = true
          attemptBytes = result.state.kind === 'Downloading' ? result.state.bytes : 0
        }
        if (before.kind === 'Downloading' && result.state.kind === 'Downloading') {
          expect(result.state.bytes).toBeGreaterThanOrEqual(before.bytes)
          expect(result.state.progress).toBeGreaterThanOrEqual(before.progress)
        }
        if (event.type === 'checksumBad') expect(result.state.kind).not.toBe('Ready')
        if (event.type === 'diskChecked' && !event.enough) expect(result.startDownload).toBe(false)
        if (event.type === 'appStarted' && event.verified && result.state.kind === 'Ready') verified = true
        if (event.type === 'checksumOk' && result.state.kind === 'Ready') verified = true
        if (result.state.kind === 'Ready') {
          expect(verified).toBe(true)
          expect(result.startDownload).toBe(false)
        }
        if (result.state.kind !== 'Downloading' && result.state.kind !== 'Verifying') downloadOpen = false
        if (result.state.kind === 'Failed' && result.deletePartial) attemptBytes = 0
        state = result.state
        expect(attemptBytes).toBeGreaterThanOrEqual(0)
      }
    }
  })
})
