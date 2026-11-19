import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import type { Settings } from '@shared/ipc'
import { LOCAL_ONLY_INTELLIGENCE_UNAVAILABLE } from '@shared/intelligence-pass'
import { areBrainContextRecordsCurrent, areBrainContextSourcesCurrent } from './brain/context'
import { createBrainContextEnvelope } from './brain/context-envelope'
import type { BrainContextOwner } from './brain/context-envelope'
import { createBrainContextDispatch } from './brain/context-dispatch'
import { withOnDeviceGate } from './on-device-intent'
import { ON_DEVICE_CHOICES, writeStoredProfile } from './brain/__fixtures__/stored-on-device-profile'

vi.mock('electron')
vi.mock('./brain/context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./brain/context')>()),
  areBrainContextRecordsCurrent: vi.fn(),
  areBrainContextSourcesCurrent: vi.fn()
}))

const owner: BrainContextOwner = {
  authSessionGeneration: 1,
  contextRevision: 1,
  brainRevision: 1,
  profileKey: 'a'.repeat(64)
}
const readyEnvelope = () =>
  createBrainContextEnvelope(owner, {
    block: 'Maria promised pricing.',
    matched: true,
    sourceReferences: [],
    sourceReferencesComplete: true,
    recordFingerprints: [{ kind: 'person', slug: 'maria-silva', digest: 'b'.repeat(64) }]
  })

/**
 * The send-time guard: the choice is read again at the point every provider attempt passes, after the brain
 * context await, so a choice made while that await is pending still stops the post.
 */
describe('the on-device guard at the provider send point', () => {
  let userData: string
  const onChoseOnDevice = (): void => writeStoredProfile(userData, ON_DEVICE_CHOICES['local summaries'])

  beforeEach(() => {
    userData = mkdtempSync(join(tmpdir(), 'asktoto-send-guard-'))
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) => {
      if (name === 'userData') return userData
      return join(userData, name)
    })
    vi.mocked(areBrainContextRecordsCurrent).mockReset()
    vi.mocked(areBrainContextSourcesCurrent).mockReset()
    vi.mocked(areBrainContextSourcesCurrent).mockResolvedValue(true)
  })

  afterEach(() => {
    rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  function setup(gate: { refusal(): string | null }) {
    const send = vi.fn()
    const onRefused = vi.fn()
    const dispatch = createBrainContextDispatch({
      getSettings: () => ({}) as Settings,
      currentOwner: () => owner,
      req: { id: 'ask-1' },
      streams: new Map<string, { abort: () => void }>(),
      onError: vi.fn(),
      gate,
      onRefused
    })
    return { send, onRefused, dispatch }
  }

  it('a choice that flips to on-device during the brain.dispatch await stops the send', async () => {
    let finishProof!: (current: boolean) => void
    vi.mocked(areBrainContextRecordsCurrent).mockReturnValue(
      new Promise<boolean>((resolve) => {
        finishProof = resolve
      })
    )
    const { send, onRefused, dispatch } = setup(withOnDeviceGate({ refusal: () => null }))
    dispatch.set(readyEnvelope())

    dispatch.dispatch(undefined, send)
    expect(send).not.toHaveBeenCalled()

    onChoseOnDevice()
    finishProof(true)
    await vi.waitFor(() => expect(onRefused).toHaveBeenCalledTimes(1))

    expect(onRefused).toHaveBeenCalledWith(LOCAL_ONLY_INTELLIGENCE_UNAVAILABLE)
    expect(send).not.toHaveBeenCalled()
  })

  it('the same dispatch sends when the profile is ordinary', async () => {
    vi.mocked(areBrainContextRecordsCurrent).mockResolvedValue(true)
    const { send, onRefused, dispatch } = setup(withOnDeviceGate({ refusal: () => null }))
    dispatch.set(readyEnvelope())

    dispatch.dispatch(undefined, send)
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1))

    expect(onRefused).not.toHaveBeenCalled()
  })

  it('a synchronous dispatch (nothing to await) is refused too, whatever the provider', () => {
    onChoseOnDevice()
    const { send, onRefused, dispatch } = setup(withOnDeviceGate({ refusal: () => null }))

    dispatch.dispatch(undefined, send)

    expect(send).not.toHaveBeenCalled()
    expect(onRefused).toHaveBeenCalledWith(LOCAL_ONLY_INTELLIGENCE_UNAVAILABLE)
  })

  it('keeps the conversation gate refusal ahead of its own', () => {
    onChoseOnDevice()
    const gate = withOnDeviceGate({ refusal: () => 'The conversation moved on.' })

    expect(gate.refusal()).toBe('The conversation moved on.')
  })

  it('the provider-attempt hook refuses after its refresh when the choice flipped during it', async () => {
    let finishProof!: (current: boolean) => void
    vi.mocked(areBrainContextRecordsCurrent).mockReturnValue(
      new Promise<boolean>((resolve) => {
        finishProof = resolve
      })
    )
    const { onRefused, dispatch } = setup(withOnDeviceGate({ refusal: () => null }))
    dispatch.set(readyEnvelope())

    const hook = dispatch.refresh()
    onChoseOnDevice()
    finishProof(true)

    await expect(hook).rejects.toThrow(LOCAL_ONLY_INTELLIGENCE_UNAVAILABLE)
    expect(onRefused).toHaveBeenCalledWith(LOCAL_ONLY_INTELLIGENCE_UNAVAILABLE)
  })

  it('the provider-attempt hook passes for an ordinary profile', async () => {
    vi.mocked(areBrainContextRecordsCurrent).mockResolvedValue(true)
    const { onRefused, dispatch } = setup(withOnDeviceGate({ refusal: () => null }))
    dispatch.set(readyEnvelope())

    await expect(dispatch.refresh()).resolves.toBeUndefined()
    expect(onRefused).not.toHaveBeenCalled()
  })
})
