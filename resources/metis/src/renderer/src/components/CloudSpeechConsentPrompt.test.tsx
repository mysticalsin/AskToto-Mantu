import type { ReactElement } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CloudSpeechConsentFlow } from '../lib/cloud-speech-consent'

const effects = vi.hoisted(() => [] as Array<() => void>)
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useEffect: (run: () => void) => {
    effects.push(run)
  }
}))
const { CloudSpeechConsentPrompt } = await import('./CloudSpeechConsentPrompt')

const consent = { requestedTracks: ['microphone'], disclosureVersion: 1 }
const afterStart = vi.fn()
const request = { rescueExisting: true, engine: 'synthetic', source: 'mic', tracks: ['microphone'], route: {} as never }

const flowWith = (overrides: Record<string, unknown>): CloudSpeechConsentFlow =>
  ({
    request: null,
    deferredStart: null,
    cancel: vi.fn(),
    accept: vi.fn(() => null),
    authorizeSettingsStart: () => true,
    takeDeferredStart: () => null,
    ...overrides
  }) as unknown as CloudSpeechConsentFlow

describe('CloudSpeechConsentPrompt: the start carries the caller continuation', () => {
  beforeEach(() => {
    effects.length = 0
  })

  it("the accepted start carries the request's continuation", () => {
    const onStart = vi.fn()
    const flow = flowWith({ request, accept: vi.fn(() => ({ rescueExisting: true, consent, afterStart })) })
    const el = CloudSpeechConsentPrompt({ flow, onStart }) as ReactElement<{ onAccept: () => void }>
    el.props.onAccept()
    expect(onStart).toHaveBeenCalledExactlyOnceWith(true, consent, afterStart)
  })

  it('a deferred on-device start carries it too', () => {
    const onStart = vi.fn()
    const flow = flowWith({
      deferredStart: { rescueExisting: false, consent, afterStart },
      takeDeferredStart: () => flow.deferredStart
    })
    CloudSpeechConsentPrompt({ flow, onStart })
    for (const run of effects.splice(0)) run()
    expect(onStart).toHaveBeenCalledExactlyOnceWith(false, consent, afterStart)
  })
})
