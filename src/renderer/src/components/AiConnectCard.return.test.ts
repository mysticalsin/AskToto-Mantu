import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AiCliFound } from '@shared/ai-clis'
import { AiConnectCard } from './AiConnectCard'
import { installRendererDom } from './AiConnectCard.dom.test'

const dust = (over: Partial<AiCliFound>): AiCliFound => ({
  key: 'dust-cli',
  label: 'Dust CLI',
  installed: false,
  signedIn: false,
  askProvider: null,
  installHow: 'npm install -g @dust-tt/dust-cli',
  ...over
})

describe('a tool installed while the card is open', () => {
  let root: Root | null = null

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('shows as soon as the person is back in Métis, with nothing to press', async () => {
    const doc = installRendererDom(vi.stubGlobal)
    let installed = false
    const detect = vi.fn(async () => [dust(installed ? { installed: true } : {})])
    const onFocus = new Set<() => void>()
    vi.stubGlobal('window', {
      ...(window as unknown as Record<string, unknown>),
      toto: { aiClisDetect: detect },
      addEventListener: (type: string, listener: () => void) => void (type === 'focus' && onFocus.add(listener)),
      removeEventListener: (type: string, listener: () => void) => void (type === 'focus' && onFocus.delete(listener))
    })
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as Element)
    await act(async () => {
      root?.render(
        createElement(AiConnectCard, {
          settings: {
            lastClickedCli: null,
            cliConnected: {},
            allowedProviders: null,
            managedKeys: []
          },
          patch: vi.fn() as never,
          variant: 'onboarding'
        })
      )
    })
    expect(host.textContent).toContain('Not installed')

    // The person installs it in a terminal and comes back.
    installed = true
    await act(async () => {
      for (const listener of [...onFocus]) listener()
    })
    expect(host.textContent).toContain('Not signed in')
    expect(host.textContent).not.toContain('Not installed')
  })

  it('does not look again on every quick switch back and forth', async () => {
    const doc = installRendererDom(vi.stubGlobal)
    let now = 1_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const detect = vi.fn(async () => [dust({})])
    const onFocus = new Set<() => void>()
    vi.stubGlobal('window', {
      ...(window as unknown as Record<string, unknown>),
      toto: { aiClisDetect: detect },
      addEventListener: (type: string, listener: () => void) => void (type === 'focus' && onFocus.add(listener)),
      removeEventListener: (type: string, listener: () => void) => void (type === 'focus' && onFocus.delete(listener))
    })
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as Element)
    await act(async () => {
      root?.render(
        createElement(AiConnectCard, {
          settings: { lastClickedCli: null, cliConnected: {}, allowedProviders: null, managedKeys: [] },
          patch: vi.fn() as never,
          variant: 'onboarding'
        })
      )
    })
    const back = async (): Promise<void> => {
      await act(async () => {
        for (const listener of [...onFocus]) listener()
      })
    }
    detect.mockClear()

    await back()
    now += 2_000
    await back()
    expect(detect).toHaveBeenCalledTimes(1)

    now += 10_000
    await back()
    expect(detect).toHaveBeenCalledTimes(2)
  })
})
