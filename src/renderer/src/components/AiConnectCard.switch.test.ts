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

const readyClaude = (): CardSettings => ({
  lastClickedCli: 'claude-cli',
  cliConnected: { 'claude-cli': true },
  allowedProviders: null,
  managedKeys: [],
  provider: 'claude-cli',
  hasKeys: {},
  dustWorkspaceId: '',
  providerModels: {}
})

function landedProvider(connected: Record<string, boolean>, exclude: CliProviderId): CardSettings['provider'] {
  return pickReadyProvider(exclude, {}, connected, '', {}, null) as CardSettings['provider']
}

describe('settings CLI switch stays off', () => {
  let root: Root | null = null

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    vi.unstubAllGlobals()
  })

  async function show(
    found: AiCliFound[],
    settings: CardSettings,
    patch?: (next: Partial<CardSettings>) => Promise<CardSettings>,
    onDisconnect?: (id: CliProviderId) => void
  ): Promise<{ host: HTMLElement; view: (next: CardSettings) => ReactElement }> {
    const doc = installRendererDom(vi.stubGlobal)
    vi.stubGlobal('window', {
      ...(window as unknown as Record<string, unknown>),
      toto: {
        aiClisDetect: () => new Promise<AiCliFound[]>(() => undefined),
        aiClisConnect: vi.fn()
      }
    })
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as Element)
    const view = (next: CardSettings): ReactElement =>
      createElement(AiConnectCard, {
        settings: next,
        patch: (patch ?? (async (value) => value as CardSettings)) as never,
        variant: 'settings',
        onDisconnect,
        initialFound: found
      })
    await act(async () => {
      root?.render(view(settings))
    })
    return { host: host as unknown as HTMLElement, view }
  }

  function cliSwitch(host: HTMLElement, name: string): HTMLElement | undefined {
    return [...host.querySelectorAll('[role="switch"]')].find((node) => node.getAttribute('aria-label')?.includes(name))
  }

  function cliRow(host: HTMLElement, key: string): HTMLElement | null {
    return host.querySelector(`[data-ai-cli="${key}"]`)
  }

  it('stays off after the AI tab disconnects the only signed-in CLI', async () => {
    const found = [row('claude-cli')]
    let current = readyClaude()
    const { host, view } = await show(found, current, undefined, (id) => {
      current = {
        ...current,
        cliConnected: { ...current.cliConnected, [id]: false },
        lastClickedCli: null,
        provider: landedProvider({ ...current.cliConnected, [id]: false }, id)
      }
    })
    expect(cliSwitch(host, 'Claude Code')?.getAttribute('aria-checked')).toBe('true')
    await act(async () => {
      cliSwitch(host, 'Claude Code')?.click()
      await Promise.resolve()
    })
    await act(async () => {
      root?.render(view(current))
    })
    const claude = cliRow(host, 'claude-cli')
    expect(claude?.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('false')
    expect(claude?.textContent).not.toContain('Connected')
    expect(host.querySelector('[role="status"]')?.textContent ?? '').not.toContain('Connected')
    expect(current.cliConnected['claude-cli']).toBe(false)
    expect(current.lastClickedCli).toBeNull()
    expect(current.provider).not.toBe('claude-cli')
  })

  it('stays off when the card itself clears the only CLI, and moves provider with it', async () => {
    const found = [row('claude-cli')]
    const patch = vi.fn(async (next: Partial<CardSettings>) => next as CardSettings)
    const { host, view } = await show(found, readyClaude(), patch)
    await act(async () => {
      cliSwitch(host, 'Claude Code')?.click()
      await Promise.resolve()
    })
    const next = patch.mock.calls[0]?.[0]
    const cleared: CardSettings = {
      ...readyClaude(),
      cliConnected: { 'claude-cli': false },
      lastClickedCli: null,
      provider: landedProvider({ 'claude-cli': false }, 'claude-cli')
    }
    expect(next).toEqual({
      cliConnected: cleared.cliConnected,
      lastClickedCli: null,
      provider: cleared.provider
    })
    await act(async () => {
      root?.render(view(cleared))
    })
    const claude = cliRow(host, 'claude-cli')
    expect(claude?.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('false')
    expect(claude?.textContent).not.toContain('Connected')
    expect(claude?.textContent).toContain('Signed in')
    expect(host.querySelector('[role="status"]')?.textContent ?? '').not.toContain('Connected')
    await act(async () => {
      cliSwitch(host, 'Claude Code')?.click()
      await Promise.resolve()
    })
    expect(patch).toHaveBeenLastCalledWith({
      provider: 'claude-cli',
      lastClickedCli: 'claude-cli',
      cliConnected: { 'claude-cli': true }
    })
  })

  it('keeps the switch off when a slower connect finishes after the user turned it off', async () => {
    const found = [row('claude-cli')]
    let release: (value: { found: AiCliFound[]; selected: 'claude-cli' }) => void = () => undefined
    const doc = installRendererDom(vi.stubGlobal)
    vi.stubGlobal('window', {
      ...(window as unknown as Record<string, unknown>),
      toto: {
        aiClisDetect: () => new Promise<AiCliFound[]>(() => undefined),
        aiClisConnect: () =>
          new Promise<{ found: AiCliFound[]; selected: 'claude-cli' }>((resolve) => {
            release = resolve
          })
      }
    })
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as Element)
    const cleared: CardSettings = {
      ...readyClaude(),
      cliConnected: { 'claude-cli': false },
      lastClickedCli: null,
      provider: landedProvider({ 'claude-cli': false }, 'claude-cli')
    }
    const view = (settings: CardSettings): ReactElement =>
      createElement(AiConnectCard, {
        settings,
        patch: async () => ({}) as never,
        variant: 'settings',
        initialFound: found
      })
    await act(async () => {
      root?.render(view(readyClaude()))
    })
    const connect = [...host.querySelectorAll('button')].find((node) =>
      node.textContent?.includes('Connect your AI CLIs')
    )
    await act(async () => {
      connect?.click()
      await Promise.resolve()
    })
    await act(async () => {
      cliSwitch(host as unknown as HTMLElement, 'Claude Code')?.click()
      await Promise.resolve()
    })
    await act(async () => {
      root?.render(view(cleared))
    })
    await act(async () => {
      release({ found, selected: 'claude-cli' })
      await Promise.resolve()
    })
    const claude = cliRow(host as unknown as HTMLElement, 'claude-cli')
    expect(claude?.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('false')
    expect(host.querySelector('[role="status"]')?.textContent ?? '').not.toContain('Connected')
  })

  it('turns the signed-in tool on again when Connect your AI CLIs is pressed after an off', async () => {
    const found = [row('claude-cli')]
    let release: (value: { found: AiCliFound[]; selected: 'claude-cli' }) => void = () => undefined
    const doc = installRendererDom(vi.stubGlobal)
    vi.stubGlobal('window', {
      ...(window as unknown as Record<string, unknown>),
      toto: {
        aiClisDetect: () => new Promise<AiCliFound[]>(() => undefined),
        aiClisConnect: () =>
          new Promise<{ found: AiCliFound[]; selected: 'claude-cli' }>((resolve) => {
            release = resolve
          })
      }
    })
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as Element)
    const cleared: CardSettings = {
      ...readyClaude(),
      cliConnected: { 'claude-cli': false },
      lastClickedCli: null,
      provider: landedProvider({ 'claude-cli': false }, 'claude-cli')
    }
    await act(async () => {
      root?.render(
        createElement(AiConnectCard, {
          settings: cleared,
          patch: async () => ({}) as never,
          variant: 'settings',
          initialFound: found
        })
      )
    })
    expect(cliSwitch(host as unknown as HTMLElement, 'Claude Code')?.getAttribute('aria-checked')).toBe('false')
    const connect = [...host.querySelectorAll('button')].find((node) =>
      node.textContent?.includes('Connect your AI CLIs')
    )
    await act(async () => {
      connect?.click()
      await Promise.resolve()
    })
    await act(async () => {
      release({ found, selected: 'claude-cli' })
      await Promise.resolve()
    })
    expect(cliSwitch(host as unknown as HTMLElement, 'Claude Code')?.getAttribute('aria-checked')).toBe('true')
  })

  it('follows the saved CLI when Ask source changes lastClickedCli behind the card', async () => {
    const found = [row('claude-cli'), row('codex-cli')]
    const both: CardSettings = {
      ...readyClaude(),
      cliConnected: { 'claude-cli': true, 'codex-cli': true }
    }
    const { host, view } = await show(found, both, async (next) => ({ ...both, ...next }) as CardSettings)
    await act(async () => {
      cliSwitch(host, 'Codex')?.click()
      await Promise.resolve()
    })
    await act(async () => {
      root?.render(view({ ...both, lastClickedCli: 'codex-cli', provider: 'codex-cli' }))
    })
    expect(cliSwitch(host, 'Codex')?.getAttribute('aria-checked')).toBe('true')
    await act(async () => {
      root?.render(view({ ...both, lastClickedCli: 'claude-cli', provider: 'claude-cli' }))
    })
    expect(cliSwitch(host, 'Claude Code')?.getAttribute('aria-checked')).toBe('true')
    expect(cliSwitch(host, 'Codex')?.getAttribute('aria-checked')).toBe('false')
  })

  it('turning one connected CLI off keeps another connected CLI on', async () => {
    const found = [row('claude-cli'), row('codex-cli')]
    const both: CardSettings = {
      ...readyClaude(),
      cliConnected: { 'claude-cli': true, 'codex-cli': true }
    }
    const patch = vi.fn(async (next: Partial<CardSettings>) => next as CardSettings)
    const { host, view } = await show(found, both, patch)
    await act(async () => {
      cliSwitch(host, 'Claude Code')?.click()
      await Promise.resolve()
    })
    const nextConnected = { 'claude-cli': false, 'codex-cli': true }
    expect(patch).toHaveBeenCalledWith({
      cliConnected: { 'claude-cli': false },
      lastClickedCli: 'codex-cli',
      provider: landedProvider(nextConnected, 'claude-cli')
    })
    await act(async () => {
      root?.render(
        view({
          ...both,
          cliConnected: nextConnected,
          lastClickedCli: 'codex-cli',
          provider: landedProvider(nextConnected, 'claude-cli')
        })
      )
    })
    expect(cliSwitch(host, 'Claude Code')?.getAttribute('aria-checked')).toBe('false')
    expect(cliSwitch(host, 'Codex')?.getAttribute('aria-checked')).toBe('true')
    expect(cliRow(host, 'claude-cli')?.textContent).not.toContain('Connected')
  })

  it('does not light up another signed-in CLI after the connected one is turned off', async () => {
    const found = [row('claude-cli'), row('codex-cli')]
    const cleared: CardSettings = {
      ...readyClaude(),
      cliConnected: { 'claude-cli': false },
      lastClickedCli: null,
      provider: 'anthropic'
    }
    const { host } = await show(found, cleared)
    expect(cliSwitch(host, 'Claude Code')?.getAttribute('aria-checked')).toBe('false')
    expect(cliSwitch(host, 'Codex')?.getAttribute('aria-checked')).toBe('false')
    expect(cliRow(host, 'codex-cli')?.textContent).not.toContain('Connected')
    expect(cliRow(host, 'claude-cli')?.textContent).not.toContain('Connected')
  })
})

const f = row
const settings = {
  lastClickedCli: null,
  cliConnected: {} as Record<string, boolean>,
  allowedProviders: null,
  managedKeys: [] as string[]
}

describe('settings detect timeout copy', () => {
  let root: Root | null = null

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('a hung settings sweep names the one Connect your AI CLIs button', async () => {
    vi.useFakeTimers()
    const doc = installRendererDom(vi.stubGlobal)
    vi.stubGlobal('window', {
      ...(window as unknown as Record<string, unknown>),
      toto: { aiClisDetect: () => new Promise<AiCliFound[]>(() => undefined), aiClisConnect: vi.fn() }
    })
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as Element)
    await act(async () => {
      root?.render(createElement(AiConnectCard, { settings, patch: async () => ({}) as never, variant: 'settings' }))
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_000)
    })
    const settingsCopy = 'Could not check local AI tools. Press Connect your AI CLIs to try again.'
    expect(host.textContent).toContain(settingsCopy)
    expect(host.textContent).toContain('Connect your AI CLIs')
    expect(host.textContent).not.toContain('Press Connect CLI')
  })
})

describe('settings CLI switch persistence', () => {
  let root: Root | null = null

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    vi.unstubAllGlobals()
  })

  const found = [
    f('claude-cli', { label: 'Claude Code', version: '2.1.4' } as Partial<AiCliFound>),
    f('codex-cli', { label: 'Codex' })
  ]

  it('turning a switch on saves that CLI and the next render keeps it on', async () => {
    const doc = installRendererDom(vi.stubGlobal)
    const patch = vi.fn(async (next: unknown) => next)
    vi.stubGlobal('window', {
      ...(window as unknown as Record<string, unknown>),
      toto: { aiClisDetect: () => new Promise<AiCliFound[]>(() => undefined), aiClisConnect: vi.fn() }
    })
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as Element)
    const view = (last: 'claude-cli' | 'codex-cli'): ReturnType<typeof createElement> =>
      createElement(AiConnectCard, {
        settings: { ...settings, lastClickedCli: last, cliConnected: { 'claude-cli': true, [last]: true } },
        patch: patch as never,
        variant: 'settings',
        onDisconnect: vi.fn(),
        initialFound: found
      })
    await act(async () => {
      root?.render(view('claude-cli'))
    })
    const codex = [...host.querySelectorAll('[role="switch"]')].find((node) =>
      node.getAttribute('aria-label')?.includes('Codex')
    )
    expect(codex).toBeTruthy()
    await act(async () => {
      codex?.click()
      await Promise.resolve()
    })
    expect(patch).toHaveBeenCalledWith({
      provider: 'codex-cli',
      lastClickedCli: 'codex-cli',
      cliConnected: { 'codex-cli': true }
    })
    await act(async () => {
      root?.render(view('codex-cli'))
    })
    const saved = [...host.querySelectorAll('[role="switch"]')].find((node) =>
      node.getAttribute('aria-label')?.includes('Codex')
    )
    expect(saved?.getAttribute('aria-checked')).toBe('true')
  })

  it('Re-scan reads tools again and does not connect them', async () => {
    const doc = installRendererDom(vi.stubGlobal)
    const detect = vi.fn(async () => [f('codex-cli', { label: 'Codex', version: '9.9.9' } as Partial<AiCliFound>)])
    const connect = vi.fn()
    vi.stubGlobal('window', {
      ...(window as unknown as Record<string, unknown>),
      toto: { aiClisDetect: detect, aiClisConnect: connect }
    })
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as Element)
    await act(async () => {
      root?.render(
        createElement(AiConnectCard, {
          settings,
          patch: async () => ({}) as never,
          variant: 'settings',
          initialFound: found
        })
      )
    })
    const rescan = [...host.querySelectorAll('button')].find((node) => node.textContent === 'Re-scan')
    expect(rescan).toBeTruthy()
    const before = detect.mock.calls.length
    await act(async () => {
      rescan?.click()
      await Promise.resolve()
    })
    expect(detect.mock.calls.length).toBe(before + 1)
    expect(connect).not.toHaveBeenCalled()
    expect(host.textContent).toContain('9.9.9')
  })

  it('a slow connect does not replace a newer re-scan', async () => {
    const doc = installRendererDom(vi.stubGlobal)
    let detectCalls = 0
    let resolveRescan: (found: AiCliFound[]) => void = () => undefined
    let resolveConnect: (value: { found: AiCliFound[]; selected: 'claude-cli' }) => void = () => undefined
    vi.stubGlobal('window', {
      ...(window as unknown as Record<string, unknown>),
      toto: {
        aiClisDetect: () => {
          detectCalls += 1
          if (detectCalls === 1) return new Promise<AiCliFound[]>(() => undefined)
          return new Promise<AiCliFound[]>((resolve) => {
            resolveRescan = resolve
          })
        },
        aiClisConnect: () =>
          new Promise<{ found: AiCliFound[]; selected: 'claude-cli' }>((resolve) => {
            resolveConnect = resolve
          })
      }
    })
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as Element)
    await act(async () => {
      root?.render(
        createElement(AiConnectCard, {
          settings,
          patch: async () => ({}) as never,
          variant: 'settings',
          initialFound: [f('claude-cli', { label: 'Claude Code' })]
        })
      )
    })
    const connectButton = [...host.querySelectorAll('button')].find((node) =>
      node.textContent?.includes('Connect your AI CLIs')
    )
    const rescan = [...host.querySelectorAll('button')].find((node) => node.textContent === 'Re-scan')
    expect(connectButton).toBeTruthy()
    expect(rescan).toBeTruthy()
    await act(async () => {
      connectButton?.click()
      await Promise.resolve()
    })
    await act(async () => {
      rescan?.click()
      await Promise.resolve()
    })
    await act(async () => {
      resolveRescan([f('codex-cli', { label: 'CodexFresh' })])
      await Promise.resolve()
    })
    await act(async () => {
      resolveConnect({ found: [f('claude-cli', { label: 'ClaudeStale' })], selected: 'claude-cli' })
      await Promise.resolve()
    })
    expect(host.textContent).toContain('CodexFresh')
    expect(host.textContent).not.toContain('ClaudeStale')
  })

  it('a switch chosen while connect is still running stays on', async () => {
    const doc = installRendererDom(vi.stubGlobal)
    let release: (value: { found: AiCliFound[]; selected: 'claude-cli' }) => void = () => undefined
    vi.stubGlobal('window', {
      ...(window as unknown as Record<string, unknown>),
      toto: {
        aiClisDetect: () => new Promise<AiCliFound[]>(() => undefined),
        aiClisConnect: () =>
          new Promise<{ found: AiCliFound[]; selected: 'claude-cli' }>((resolve) => {
            release = resolve
          })
      }
    })
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as Element)
    await act(async () => {
      root?.render(
        createElement(AiConnectCard, {
          settings,
          patch: async () => ({}) as never,
          variant: 'settings',
          onDisconnect: vi.fn(),
          initialFound: found
        })
      )
    })
    const connectButton = [...host.querySelectorAll('button')].find((node) =>
      node.textContent?.includes('Connect your AI CLIs')
    )
    await act(async () => {
      connectButton?.click()
      await Promise.resolve()
    })
    const codex = [...host.querySelectorAll('[role="switch"]')].find((node) =>
      node.getAttribute('aria-label')?.includes('Codex')
    )
    await act(async () => {
      codex?.click()
      await Promise.resolve()
    })
    await act(async () => {
      release({ found, selected: 'claude-cli' })
      await Promise.resolve()
    })
    const saved = [...host.querySelectorAll('[role="switch"]')].find((node) =>
      node.getAttribute('aria-label')?.includes('Codex')
    )
    expect(saved?.getAttribute('aria-checked')).toBe('true')
  })
})
