/**
 * model-provisioning.ts: the one decision record for the default on-device speech model.
 * It does not touch the network. downloadVerified still moves bytes, and one writer claims the enqueue.
 */
import { z } from 'zod'

export type PauseReason = 'offline' | 'lowDisk' | 'userPaused'

export type ModelProvisioningState =
  | { kind: 'NotStarted' }
  | { kind: 'DisclosurePending' }
  | { kind: 'Declined' }
  | {
      kind: 'CheckingPreconditions'
      offset: number
      bytes: number
      progress: number
      disk: boolean | null
      online: boolean | null
    }
  | { kind: 'Downloading'; progress: number; bytes: number; offset: number }
  | { kind: 'Verifying' }
  | { kind: 'Ready' }
  | { kind: 'Failed'; reason: string; retryable: boolean }
  | { kind: 'Paused'; reason: PauseReason; progress: number; bytes: number; offset: number }

export type ModelProvisioningEvent =
  | { type: 'appStarted'; verified: boolean; disclosureShown?: boolean }
  | { type: 'networkChanged'; online: boolean }
  | { type: 'diskChecked'; enough: boolean }
  | { type: 'chunkReceived'; bytes: number }
  | { type: 'downloadComplete' }
  | { type: 'checksumOk' }
  | { type: 'checksumBad' }
  | { type: 'error'; reason: string; retryable: boolean }
  | { type: 'retry' }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'disclosureShown' }
  | { type: 'decline' }

export interface ModelProvisioningResult {
  state: ModelProvisioningState
  startDownload: boolean
  deletePartial: boolean
}

export const initialModelProvisioningState: ModelProvisioningState = { kind: 'NotStarted' }

const hold = (state: ModelProvisioningState): ModelProvisioningResult => ({
  state,
  startDownload: false,
  deletePartial: false
})

const nums = (state: ModelProvisioningState): { offset: number; bytes: number; progress: number } => {
  if (state.kind === 'Downloading' || state.kind === 'Paused' || state.kind === 'CheckingPreconditions') {
    return { offset: state.offset, bytes: state.bytes, progress: state.progress }
  }
  return { offset: 0, bytes: 0, progress: 0 }
}

const settle = (
  offset: number,
  bytes: number,
  progress: number,
  disk: boolean | null,
  online: boolean | null
): ModelProvisioningResult => {
  if (disk === false) return hold({ kind: 'Paused', reason: 'lowDisk', offset, bytes, progress })
  if (online === false) return hold({ kind: 'Paused', reason: 'offline', offset, bytes, progress })
  if (disk === true && online === true) {
    return {
      state: { kind: 'Downloading', offset, bytes, progress: bytes },
      startDownload: true,
      deletePartial: false
    }
  }
  return hold({ kind: 'CheckingPreconditions', offset, bytes, progress, disk, online })
}

export function transitionModelProvisioning(
  state: ModelProvisioningState,
  event: ModelProvisioningEvent
): ModelProvisioningResult {
  if (event.type === 'checksumBad') {
    return {
      state: { kind: 'Failed', reason: 'checksum', retryable: true },
      startDownload: false,
      deletePartial: state.kind === 'Verifying'
    }
  }
  if (event.type === 'appStarted') {
    if (state.kind === 'Declined') return hold(state)
    if (state.kind === 'Paused' && state.reason === 'userPaused') return hold(state)
    if (state.kind === 'Ready') return hold(event.verified ? state : { kind: 'Verifying' })
    if (event.verified) return hold({ kind: 'Ready' })
    if (
      !event.disclosureShown &&
      (state.kind === 'NotStarted' || state.kind === 'DisclosurePending' || state.kind === 'Failed')
    ) {
      return hold({ kind: 'DisclosurePending' })
    }
    const place = nums(state)
    return settle(place.offset, place.bytes, place.progress, null, null)
  }
  if (event.type === 'disclosureShown') {
    if (state.kind === 'Declined' || (state.kind === 'Paused' && state.reason === 'userPaused')) return hold(state)
    if (state.kind === 'DisclosurePending' || state.kind === 'NotStarted') return settle(0, 0, 0, null, null)
    return hold(state)
  }
  if (event.type === 'decline') return hold({ kind: 'Declined' })
  if (state.kind === 'Ready') return hold(state)

  if (event.type === 'diskChecked') {
    if (state.kind === 'CheckingPreconditions')
      return settle(state.offset, state.bytes, state.progress, event.enough, state.online)
    if (state.kind === 'Paused' && state.reason === 'lowDisk' && event.enough) {
      return settle(state.offset, state.bytes, state.progress, true, null)
    }
    return hold(state)
  }

  if (event.type === 'networkChanged') {
    if (state.kind === 'Paused' && state.reason === 'userPaused') return hold(state)
    if (state.kind === 'Downloading' && event.online) return hold(state)
    if (state.kind === 'Downloading' && !event.online) {
      return hold({
        kind: 'Paused',
        reason: 'offline',
        progress: state.progress,
        bytes: state.bytes,
        offset: state.offset
      })
    }
    if (state.kind === 'CheckingPreconditions') {
      return settle(state.offset, state.bytes, state.progress, state.disk, event.online)
    }
    if (state.kind === 'Paused' && state.reason === 'offline' && event.online) {
      return settle(state.offset, state.bytes, state.progress, null, true)
    }
    return hold(state)
  }

  if (event.type === 'chunkReceived') {
    if (state.kind !== 'Downloading' || event.bytes < state.bytes) return hold(state)
    return hold({ kind: 'Downloading', bytes: event.bytes, offset: event.bytes, progress: event.bytes })
  }

  if (event.type === 'downloadComplete') {
    if (state.kind !== 'Downloading') return hold(state)
    return hold({ kind: 'Verifying' })
  }

  if (event.type === 'checksumOk') {
    if (state.kind !== 'Verifying') return hold(state)
    return hold({ kind: 'Ready' })
  }

  if (event.type === 'error') return hold({ kind: 'Failed', reason: event.reason, retryable: event.retryable })

  if (event.type === 'retry') {
    if (state.kind === 'Failed' && state.retryable) return settle(0, 0, 0, null, null)
    return hold(state)
  }

  if (event.type === 'pause') {
    if (state.kind === 'Downloading' || state.kind === 'CheckingPreconditions') {
      const place = nums(state)
      return hold({ kind: 'Paused', reason: 'userPaused', ...place })
    }
    return hold(state)
  }

  if (event.type === 'resume' && state.kind === 'Paused' && state.reason === 'userPaused') {
    return settle(state.offset, state.bytes, state.progress, null, true)
  }

  return hold(state)
}

const StateSchema: z.ZodType<ModelProvisioningState> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('NotStarted') }).strict(),
  z.object({ kind: z.literal('DisclosurePending') }).strict(),
  z.object({ kind: z.literal('Declined') }).strict(),
  z
    .object({
      kind: z.literal('CheckingPreconditions'),
      offset: z.number().nonnegative(),
      bytes: z.number().nonnegative(),
      progress: z.number().nonnegative(),
      disk: z.boolean().nullable(),
      online: z.boolean().nullable()
    })
    .strict(),
  z
    .object({
      kind: z.literal('Downloading'),
      progress: z.number().nonnegative(),
      bytes: z.number().nonnegative(),
      offset: z.number().nonnegative()
    })
    .strict(),
  z.object({ kind: z.literal('Verifying') }).strict(),
  z.object({ kind: z.literal('Ready') }).strict(),
  z.object({ kind: z.literal('Failed'), reason: z.string().min(1).max(64), retryable: z.boolean() }).strict(),
  z
    .object({
      kind: z.literal('Paused'),
      reason: z.enum(['offline', 'lowDisk', 'userPaused']),
      progress: z.number().nonnegative(),
      bytes: z.number().nonnegative(),
      offset: z.number().nonnegative()
    })
    .strict()
])

export function restoreModelProvisioning(value: unknown): ModelProvisioningState {
  const parsed = StateSchema.safeParse(value)
  return parsed.success ? parsed.data : initialModelProvisioningState
}

/** One in-flight enqueue for a component. A second claim does not run the writer. */
export function createSingleTransferWriter() {
  const held = new Set<string>()
  return {
    claim(id: string, write: () => void): boolean {
      if (held.has(id)) return false
      held.add(id)
      try {
        write()
        return true
      } catch (error) {
        held.delete(id)
        throw error
      }
    },
    release(id: string): void {
      held.delete(id)
    }
  }
}

export type SingleTransferWriter = ReturnType<typeof createSingleTransferWriter>

/** Apply startup facts in order: files, disk, then the link. The last step starts at most one download. */
export function driveModelProvisioning(
  state: ModelProvisioningState,
  facts: {
    verified: boolean
    enoughDisk: boolean
    online: boolean
    disclosureShown?: boolean
    declined?: boolean
    userPaused?: boolean
  }
): ModelProvisioningResult {
  if (facts.declined || state.kind === 'Declined') return hold({ kind: 'Declined' })
  if (facts.userPaused || (state.kind === 'Paused' && state.reason === 'userPaused')) {
    const place = state.kind === 'Paused' ? state : { offset: 0, bytes: 0, progress: 0 }
    return hold({
      kind: 'Paused',
      reason: 'userPaused',
      offset: place.offset,
      bytes: place.bytes,
      progress: place.progress
    })
  }
  let current = transitionModelProvisioning(state, {
    type: 'appStarted',
    verified: facts.verified,
    disclosureShown: facts.disclosureShown === true
  })
  if (current.state.kind === 'CheckingPreconditions') {
    current = transitionModelProvisioning(current.state, { type: 'diskChecked', enough: facts.enoughDisk })
  }
  if (current.state.kind === 'CheckingPreconditions') {
    current = transitionModelProvisioning(current.state, { type: 'networkChanged', online: facts.online })
  }
  return current
}
