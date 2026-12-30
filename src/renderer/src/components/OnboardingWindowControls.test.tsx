import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { button, installDocument, type MiniNode } from '../test-helpers/brain-record-share-dom'
import { OnboardingWindowControls } from './OnboardingWindowControls'

describe('OnboardingWindowControls', () => {
  it('renders Minimize, Windowed toggle, and Quit buttons with Métis branding', () => {
    const html = renderToStaticMarkup(<OnboardingWindowControls />)
    expect(html).toContain('aria-label="Minimize"')
    expect(html).toContain('data-onboarding-windowed-toggle')
    expect(html).toContain('aria-label="Windowed mode"')
    expect(html).toContain('aria-label="Quit Métis"')
    expect(html).not.toMatch(/asktoto/i)
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

async function mount(settings: { onboardingDone: boolean; onboardingDoneAt: number }, signedOut = false) {
  const sent: unknown[] = []
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined })
  const doc = installDocument()
  Object.assign(window, {
    localStorage,
    toto: {
      getSettings: async () => settings,
      setSettings: async (patch: object) => {
        sent.push(patch)
        return { ...settings, ...patch }
      },
      onboardingExit: (destination: string) => sent.push(destination)
    }
  })
  const host = doc.createElement('div')
  const root = createRoot(host as unknown as Element)
  await act(async () => root.render(createElement(OnboardingWindowControls, { signedOut })))
  return { host, root, sent }
}

const back = (host: MiniNode) => button(host, 'Back to Métis')

describe('leaving a replay of set-up', () => {
  it('saves set-up as done, then returns to the app', async () => {
    const { host, root, sent } = await mount({ onboardingDone: false, onboardingDoneAt: 1 })
    await act(async () => back(host)!.click())
    expect(sent).toEqual([{ onboardingDone: true }, 'answer'])
    await act(async () => root.unmount())
  })

  it('is not offered on a first run, nor outside set-up', async () => {
    for (const settings of [
      { onboardingDone: false, onboardingDoneAt: 0 },
      { onboardingDone: true, onboardingDoneAt: 1 }
    ]) {
      const { host, root } = await mount(settings)
      expect(back(host)).toBeNull()
      await act(async () => root.unmount())
    }
  })

  it('is not offered while sign-in is required: set-up cannot be saved then', async () => {
    const { host, root } = await mount({ onboardingDone: false, onboardingDoneAt: 1 }, true)
    expect(back(host)).toBeNull()
    await act(async () => root.unmount())
  })
})
