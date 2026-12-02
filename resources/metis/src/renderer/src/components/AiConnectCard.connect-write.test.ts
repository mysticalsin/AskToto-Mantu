import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AiCliFound } from '@shared/ai-clis'
import type { CliProviderId } from '@shared/ask-routing'
import { pickReadyProvider } from '../features/settings/provider-readiness'
import { AiConnectCard } from './AiConnectCard'
import { installRendererDom } from './AiConnectCard.dom.test'

const row = (key: AiCliFound['key'], over: Partial<AiCliFound> = {}): AiCliFound => ({
  key,
  label: key === 'claude-cli' ? 'Claude Code' : key === 'codex-cli' ? 'Codex' : key,
  installed: true,
  signedIn: true,
  askProvider: key === 'cursor-cli' || key === 'grok-cli' || key === 'dust-cli' ? null : (key as CliProviderId),
  installHow: 'npm install -g example-cli',
  ...over
})

type CardSettings = {
  lastClickedCli: CliProviderId | null
  cliConnected: Record<string, boolean>
  allowedProviders: null
  managedKeys: string[]
  provider: 'claude-cli' | 'codex-cli' | 'anthropic'
  hasKeys: Record<string, boolean>
  dustWorkspaceId: string
  providerModels: Record<string, string>
}

function ready(over: Partial<CardSettings> = {}): CardSettings {
  return {
    lastClickedCli: 'claude-cli',
    cliConnected: { 'claude-cli': true },
    allowedProviders: null,
    managedKeys: [],
    provider: 'claude-cli',
    hasKeys: {},
    dustWorkspaceId: '',
    providerModels: {},
    ...over
  }
}

function landed(connected: Record<string, boolean>, exclude: CliProviderId): CardSettings['provider'] {
  return pickReadyProvider(exclude, {}, connected, '', {}, null) as CardSettings['provider']
}

describe('Connect sweep write loses to a toggle made while Checking', () => {
  let root: Root | null = null

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    vi.unstubAllGlobals()
  })

  async function flush(): Promise<void> {
    for (let i = 0; i < 8; i += 1) await Promise.resolve()
  }

  async function mount(
    found: AiCliFound[],
    initial: CardSettings,
    options: { onDisconnect?: boolean } = {}
  ): Promise<{
    host: HTMLElement
    store: { current: CardSettings }
    events: string[]
    release: (selected?: CliProviderId) => void
    resolveRescan: (found: AiCliFound[]) => void
    view: (next: CardSettings) => ReactElement
    patch: ReturnType<typeof vi.fn>
  }> {
    const doc = installRendererDom(vi.stubGlobal)
    let detectCalls = 0
    let resolveRescan: (found: AiCliFound[]) => void = () => undefined
    const store = { current: initial }
    const events: string[] = []
    let release: (selected?: CliProviderId) => void = () => undefined
    const patch = vi.fn(async (next: Partial<CardSettings>) => {
      store.current = {
        ...store.current,
        ...next,
        cliConnected: next.cliConnected
          ? { ...store.current.cliConnected, ...next.cliConnected }
          : store.current.cliConnected
      }
      events.push('patch')
      return store.current
    })
    vi.stubGlobal('window', {
      ...(window as unknown as Record<string, unknown>),
      toto: {
        getSettings: async () => ({ ...store.current, cliConnected: { ...store.current.cliConnected } }),
        aiClisDetect: () => {
          detectCalls += 1
          if (detectCalls === 1) return new Promise<AiCliFound[]>(() => undefined)
          return new Promise<AiCliFound[]>((resolve) => {
            resolveRescan = resolve
          })
        },
        aiClisConnect: () =>
          new Promise<{ found: AiCliFound[]; selected: CliProviderId | null }>((resolve) => {
            release = (selected = 'claude-cli') => {
              const turnedOn: Record<string, boolean> = {}
              for (const item of found) {
                const id = item.askProvider
                if (id && store.current.cliConnected[id] !== true) turnedOn[id] = true
              }
              store.current = {
                ...store.current,
                cliConnected: { ...store.current.cliConnected, ...turnedOn },
                lastClickedCli: selected,
                provider: selected as CardSettings['provider']
              }
              events.push('sweep')
              resolve({ found, selected })
            }
          })
      }
    })
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as Element)
    const onDisconnect = options.onDisconnect
      ? (id: CliProviderId): void => {
          const cliConnected = { ...store.current.cliConnected, [id]: false }
          const lastClickedCli =
            store.current.lastClickedCli === id
              ? ((Object.keys(cliConnected).find((other) => other !== id && cliConnected[other]) as CliProviderId) ??
                null)
              : store.current.lastClickedCli
          store.current = {
            ...store.current,
            cliConnected,
            lastClickedCli,
            provider: store.current.provider === id ? landed(cliConnected, id) : store.current.provider
          }
          events.push('off')
        }
      : undefined
    const view = (next: CardSettings): ReactElement =>
      createElement(AiConnectCard, {
        settings: next,
        patch: patch as never,
        variant: 'settings',
        onDisconnect,
        initialFound: found
      })
    await act(async () => {
      root?.render(view(store.current))
    })
    return {
      host: host as unknown as HTMLElement,
      store,
      events,
      release: (selected) => release(selected),
      resolveRescan: (next) => resolveRescan(next),
      view,
      patch
    }
  }

  function cliSwitch(host: HTMLElement, name: string): HTMLElement | undefined {
    return [...host.querySelectorAll('[role="switch"]')].find((node) => node.getAttribute('aria-label')?.includes(name))
  }

  function connectButton(host: HTMLElement): HTMLElement | undefined {
    return [...host.querySelectorAll('button')].find((node) => node.textContent?.includes('Connect your AI CLIs'))
  }

  async function clickConnectThen(host: HTMLElement, name: string): Promise<void> {
    await act(async () => {
      connectButton(host)?.click()
      await flush()
    })
    await act(async () => {
      cliSwitch(host, name)?.click()
      await flush()
    })
  }

  async function finishSweep(
    release: (selected?: CliProviderId) => void,
    view: (next: CardSettings) => ReactElement,
    store: { current: CardSettings },
    selected?: CliProviderId
  ): Promise<void> {
    await act(async () => {
      release(selected)
      await flush()
    })
    await act(async () => {
      root?.render(view(store.current))
    })
  }

  it('keeps the only CLI off after the sweep writes it back on', async () => {
    const found = [row('claude-cli')]
    const { host, store, events, release, view, patch } = await mount(found, ready())
    expect(cliSwitch(host, 'Claude Code')?.getAttribute('aria-checked')).toBe('true')
    await clickConnectThen(host, 'Claude Code')
    await finishSweep(release, view, store)
    const claude = host.querySelector('[data-ai-cli="claude-cli"]')
    expect(events.join('>')).toContain('sweep>patch')
    expect(patch.mock.calls.at(-1)?.[0]).toMatchObject({
      cliConnected: { 'claude-cli': false },
      lastClickedCli: null
    })
    expect(patch.mock.calls.at(-1)?.[0]?.provider).not.toBe('claude-cli')
    expect(store.current.cliConnected['claude-cli']).toBe(false)
    expect(store.current.lastClickedCli).toBeNull()
    expect(store.current.provider).not.toBe('claude-cli')
    expect(claude?.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('false')
    expect(claude?.textContent).not.toContain('Connected')
    expect(claude?.textContent).toContain('Signed in')
  })

  it('keeps the only CLI off after the sweep when Checking clears it on the AI tab', async () => {
    const found = [row('claude-cli')]
    const { host, store, events, release, view, patch } = await mount(found, ready(), { onDisconnect: true })
    await clickConnectThen(host, 'Claude Code')
    expect(store.current.cliConnected['claude-cli']).toBe(false)
    await finishSweep(release, view, store)
    const claude = host.querySelector('[data-ai-cli="claude-cli"]')
    expect(events.join('>')).toContain('sweep>patch')
    expect(patch.mock.calls.at(-1)?.[0]).toMatchObject({
      cliConnected: { 'claude-cli': false },
      lastClickedCli: null
    })
    expect(patch.mock.calls.at(-1)?.[0]?.provider).not.toBe('claude-cli')
    expect(store.current.cliConnected['claude-cli']).toBe(false)
    expect(store.current.lastClickedCli).toBeNull()
    expect(store.current.provider).not.toBe('claude-cli')
    expect(claude?.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('false')
    expect(claude?.textContent).not.toContain('Connected')
  })

  it('keeps a different CLI the user turned on after the sweep writes Claude back', async () => {
    const found = [row('claude-cli'), row('codex-cli')]
    const { host, store, events, release, view } = await mount(found, ready())
    await clickConnectThen(host, 'Codex')
    await finishSweep(release, view, store, 'claude-cli')
    expect(events.join('>')).toContain('sweep>patch')
    expect(store.current.lastClickedCli).toBe('codex-cli')
    expect(store.current.provider).toBe('codex-cli')
    expect(store.current.cliConnected['codex-cli']).toBe(true)
    expect(store.current.cliConnected['claude-cli']).toBe(true)
    expect(cliSwitch(host, 'Codex')?.getAttribute('aria-checked')).toBe('true')
    expect(cliSwitch(host, 'Claude Code')?.getAttribute('aria-checked')).toBe('false')
  })

  it('keeps the other connected CLI when the sweep turns the one just switched off back on', async () => {
    const found = [row('claude-cli'), row('codex-cli')]
    const both = ready({ cliConnected: { 'claude-cli': true, 'codex-cli': true } })
    const { host, store, events, release, view } = await mount(found, both)
    await clickConnectThen(host, 'Claude Code')
    await finishSweep(release, view, store, 'claude-cli')
    const cleared = { 'claude-cli': false, 'codex-cli': true }
    expect(events.join('>')).toContain('sweep>patch')
    expect(store.current.cliConnected['claude-cli']).toBe(false)
    expect(store.current.cliConnected['codex-cli']).toBe(true)
    expect(store.current.lastClickedCli).toBe('codex-cli')
    expect(store.current.provider).toBe(landed(cleared, 'claude-cli'))
    expect(cliSwitch(host, 'Claude Code')?.getAttribute('aria-checked')).toBe('false')
    expect(cliSwitch(host, 'Codex')?.getAttribute('aria-checked')).toBe('true')
    expect(host.querySelector('[data-ai-cli="claude-cli"]')?.textContent).not.toContain('Connected')
  })

  it('keeps an API provider when the sweep selects the CLI just turned off', async () => {
    const found = [row('claude-cli')]
    const { host, store, events, release, view } = await mount(found, ready({ provider: 'anthropic' }))
    await clickConnectThen(host, 'Claude Code')
    await finishSweep(release, view, store)
    const claude = host.querySelector('[data-ai-cli="claude-cli"]')
    expect(events.join('>')).toContain('sweep>patch')
    expect(store.current.provider).toBe('anthropic')
    expect(store.current.cliConnected['claude-cli']).toBe(false)
    expect(store.current.lastClickedCli).toBeNull()
    expect(claude?.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('false')
    expect(claude?.textContent).not.toContain('Connected')
  })

  it('keeps the later toggle when the choice changes again during Checking', async () => {
    const found = [row('claude-cli'), row('codex-cli')]
    const { host, store, events, release, view } = await mount(found, ready())
    await act(async () => {
      connectButton(host)?.click()
      await flush()
    })
    await act(async () => {
      cliSwitch(host, 'Claude Code')?.click()
      await flush()
    })
    await act(async () => {
      root?.render(view(store.current))
    })
    await act(async () => {
      cliSwitch(host, 'Codex')?.click()
      await flush()
    })
    await finishSweep(release, view, store, 'claude-cli')
    expect(events.join('>')).toContain('sweep>patch')
    expect(store.current.provider).toBe('codex-cli')
    expect(store.current.lastClickedCli).toBe('codex-cli')
    expect(store.current.cliConnected['claude-cli']).toBe(false)
    expect(store.current.cliConnected['codex-cli']).toBe(true)
    expect(cliSwitch(host, 'Codex')?.getAttribute('aria-checked')).toBe('true')
    expect(cliSwitch(host, 'Claude Code')?.getAttribute('aria-checked')).toBe('false')
  })

  it('keeps the off choice when Re-scan replaces the list before the sweep resolves', async () => {
    const found = [row('claude-cli', { label: 'ClaudeStale' })]
    const { host, store, events, release, resolveRescan, view } = await mount(found, ready())
    await clickConnectThen(host, 'ClaudeStale')
    const rescan = [...host.querySelectorAll('button')].find((node) => node.textContent === 'Re-scan')
    expect(rescan).toBeTruthy()
    await act(async () => {
      rescan?.click()
      await flush()
    })
    await act(async () => {
      resolveRescan([row('codex-cli', { label: 'CodexFresh' })])
      await flush()
    })
    await finishSweep(release, view, store)
    expect(events.join('>')).toContain('sweep>patch')
    expect(store.current.cliConnected['claude-cli']).toBe(false)
    expect(store.current.lastClickedCli).toBeNull()
    expect(store.current.provider).not.toBe('claude-cli')
    expect(host.textContent).toContain('CodexFresh')
    expect(host.textContent).not.toContain('ClaudeStale')
  })

  it('turning one off mid-sweep keeps the others connected', async () => {
    const found = [row('claude-cli'), row('codex-cli')]
    const initial = ready({ cliConnected: { 'claude-cli': true, 'codex-cli': false } })
    const { host, store, events, release, view, patch } = await mount(found, initial)
    await clickConnectThen(host, 'Claude Code')
    await finishSweep(release, view, store, 'claude-cli')
    expect(events.join('>')).toContain('sweep>patch')
    expect(patch.mock.calls.at(-1)?.[0]?.cliConnected).toEqual({ 'claude-cli': false })
    expect(patch.mock.calls.at(-1)?.[0]?.cliConnected).not.toHaveProperty('codex-cli')
    expect(store.current.cliConnected['claude-cli']).toBe(false)
    expect(store.current.cliConnected['codex-cli']).toBe(true)
    expect(store.current.lastClickedCli).toBe('codex-cli')
    expect(store.current.provider).not.toBe('claude-cli')
    expect(cliSwitch(host, 'Claude Code')?.getAttribute('aria-checked')).toBe('false')
    expect(cliSwitch(host, 'Codex')?.getAttribute('aria-checked')).toBe('true')
    expect(host.querySelector('[data-ai-cli="claude-cli"]')?.textContent).not.toContain('Connected')
  })

  it('still selects a signed-in CLI when Connect is not interrupted', async () => {
    const found = [row('claude-cli')]
    const off = ready({
      cliConnected: { 'claude-cli': false },
      lastClickedCli: null,
      provider: 'anthropic'
    })
    const { host, store, events, release, view } = await mount(found, off)
    expect(cliSwitch(host, 'Claude Code')?.getAttribute('aria-checked')).toBe('false')
    await act(async () => {
      connectButton(host)?.click()
      await flush()
    })
    await finishSweep(release, view, store)
    expect(events.join('>')).not.toContain('sweep>patch')
    expect(store.current.cliConnected['claude-cli']).toBe(true)
    expect(store.current.lastClickedCli).toBe('claude-cli')
    expect(store.current.provider).toBe('claude-cli')
    expect(cliSwitch(host, 'Claude Code')?.getAttribute('aria-checked')).toBe('true')
  })
})
