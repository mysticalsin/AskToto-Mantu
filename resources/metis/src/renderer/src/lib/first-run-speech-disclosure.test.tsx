import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SpeechPackComponentId, SpeechPackEngine } from '../../../main/features/components/speech-pack/engine'
import { createSpeechPackService } from '../../../main/features/components'
import { HeroWelcome } from '../components/OnboardingWelcomeScene'

vi.mock('electron', () => ({
  utilityProcess: {
    fork: () => {
      throw new Error('no utility host')
    }
  },
  app: { getPath: () => '/tmp' },
  net: { isOnline: () => true }
}))

const roots: string[] = []

describe('first launch speech disclosure', () => {
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  })

  it('a fresh first launch with Settings never opened reaches Downloading after the disclosure renders, and Declined never starts', async () => {
    const fresh = serviceAt()
    let shown: Promise<void> = Promise.resolve()
    const html = renderToStaticMarkup(
      createElement(HeroWelcome, {
        onBegin: () => undefined,
        onSpeechShown: () => {
          shown = fresh.service.noteDisclosureShown()
        }
      })
    )
    expect(html).toContain('Parakeet downloads from huggingface.co (640 MB)')
    expect(html).toContain('on this device')
    expect(html).toContain('Turn off')
    expect(html).not.toContain('Whisper')
    await shown
    expect(fresh.enqueue).toHaveBeenCalledTimes(1)

    const declined = serviceAt()
    await declined.service.setProvisioningChoice('decline')
    let declinedShown: Promise<void> = Promise.resolve()
    renderToStaticMarkup(
      createElement(HeroWelcome, {
        onBegin: () => undefined,
        onSpeechShown: () => {
          declinedShown = declined.service.noteDisclosureShown()
        }
      })
    )
    await declinedShown
    await declined.service.startDefaultProvisioning({ online: () => true })
    expect(declined.enqueue).not.toHaveBeenCalled()
  })
})

function serviceAt() {
  const root = mkdtempSync(join(tmpdir(), 'first-run-speech-'))
  roots.push(root)
  const enqueue = vi.fn()
  const service = createSpeechPackService({
    resourcesRoot: '/missing',
    packaged: false,
    rootDir: root,
    selectedEngine: () => 'parakeet',
    policyAllowsTransfer: () => true,
    featureEnabled: () => true,
    fixtureWavPath: '/fixture.wav',
    hostAllowed: () => true,
    engineRuntimeReady: async () => true,
    createEngine: () => fakeEngine(enqueue)
  })
  return { service, enqueue, root }
}

function fakeEngine(enqueue: ReturnType<typeof vi.fn>): SpeechPackEngine {
  return {
    initialise: async () => undefined,
    getState: () => ({ status: 'not-installed' }),
    states: () => ({}) as Record<SpeechPackComponentId, never>,
    subscribe: () => () => undefined,
    enqueue: enqueue as SpeechPackEngine['enqueue'],
    repair: vi.fn(),
    pause: vi.fn(),
    cancel: vi.fn(),
    whenIdle: async () => undefined,
    evict: async () => ({ ok: true, bytesFreed: 0 })
  }
}
