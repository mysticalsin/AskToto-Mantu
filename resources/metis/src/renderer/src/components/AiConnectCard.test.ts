import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AiCliFound } from '@shared/ai-clis'
import { AiConnectCard, rowsToShow } from './AiConnectCard'
import { installRendererDom } from './AiConnectCard.dom.test'

const f = (key: AiCliFound['key'], over: Partial<AiCliFound> = {}): AiCliFound => ({
  key,
  label: key,
  installed: true,
  signedIn: true,
  askProvider: key === 'grok-cli' || key === 'dust-cli' ? null : (key as AiCliFound['askProvider']),
  installHow: 'x',
  ...over
})
const settings = { lastClickedCli: null, cliConnected: {}, allowedProviders: null, managedKeys: [] }

describe('AiConnectCard', () => {
  it('is ONE connect button, and never separate Claude Code or Codex connect buttons', () => {
    for (const variant of ['settings', 'onboarding'] as const) {
      const html = renderToStaticMarkup(
        createElement(AiConnectCard, { settings, patch: async () => ({}) as never, variant })
      )
      expect([...html.matchAll(/<button/g)]).toHaveLength(1)
      expect(html).toContain(variant === 'settings' ? 'Connect your AI CLIs' : 'Connect CLI')
      expect(html).not.toMatch(/Connect (Claude Code|Codex)/)
    }
  })

  it('uses the Dust connect button on both steps, with an accent selected state', () => {
    const dust =
      'no-drag cl-focus rounded-[8px] bg-[var(--cl-primary)] px-3 py-1.5 text-[12px] font-medium text-white'
    const buttonClass = (html: string): string => html.match(/<button[^>]*class="([^"]*)"/)?.[1] ?? ''
    for (const variant of ['settings', 'onboarding'] as const) {
      const html = renderToStaticMarkup(
        createElement(AiConnectCard, { settings, patch: async () => ({}) as never, variant })
      )
      const klass = buttonClass(html)
      expect(klass, variant).toContain(dust)
      expect(klass, variant).not.toContain('rounded-full')
      expect(klass, variant).not.toContain('bg-[var(--color-accent)]')
      expect(html).not.toMatch(/#[0-9a-fA-F]{3,6}|rgb\(|bg-(blue|green|red|orange|emerald|sky)-/)
    }
    const selected = renderToStaticMarkup(
      createElement(AiConnectCard, {
        settings,
        patch: async () => ({}) as never,
        variant: 'onboarding',
        initialFound: [f('claude-cli', { label: 'Claude Code' })]
      })
    )
    expect(selected).toContain('var(--color-accent)')
    expect(buttonClass(selected)).toContain(dust)
    expect(selected).not.toContain('rounded-full bg-[var(--color-accent)]')
  })

  it('onboarding and Settings list every tool in the sweep, including one that is not installed', () => {
    const all = [
      f('claude-cli'),
      f('codex-cli', { installed: false, signedIn: false }),
      f('grok-cli'),
      f('dust-cli', { installed: false })
    ]
    const keys = ['claude-cli', 'codex-cli', 'grok-cli', 'dust-cli']
    expect(rowsToShow(all, 'onboarding').map((x) => x.key)).toEqual(keys)
    expect(rowsToShow(all, 'settings').map((x) => x.key)).toEqual(keys)
  })
})

const AI_DETECT_TIMEOUT_COPY = 'Could not check local AI tools. Press Connect CLI to try again.'


describe('AiConnectCard detect timeout', () => {
  let root: Root | null = null

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('a hung aiClisDetect leaves loading for an inline retry status within 8s', async () => {
    vi.useFakeTimers()
    const doc = installRendererDom(vi.stubGlobal)
    const detect = vi.fn(() => new Promise<AiCliFound[]>(() => undefined))
    vi.stubGlobal('window', {
      ...(window as unknown as Record<string, unknown>),
      toto: { aiClisDetect: detect, aiClisConnect: vi.fn() }
    })
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as Element)
    await act(async () => {
      root?.render(createElement(AiConnectCard, { settings, patch: async () => ({}) as never, variant: 'onboarding' }))
    })
    expect(host.textContent).not.toContain(AI_DETECT_TIMEOUT_COPY)
    expect(host.textContent).toContain('Connect CLI')
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(7_999)
    })
    expect(host.textContent).not.toContain(AI_DETECT_TIMEOUT_COPY)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(host.textContent).toContain(AI_DETECT_TIMEOUT_COPY)
    expect(host.querySelector('[role="status"]')?.textContent).toContain(AI_DETECT_TIMEOUT_COPY)
    expect(host.textContent).toContain('Connect CLI')
  })

  it('unmounting clears the detect timer before it can settle', async () => {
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
    const armed = vi.getTimerCount()
    expect(armed).toBeGreaterThan(0)
    await act(async () => root?.unmount())
    root = null
    expect(vi.getTimerCount()).toBeLessThan(armed)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_000)
    })
    expect(host.textContent).not.toContain(AI_DETECT_TIMEOUT_COPY)
  })

  it('a detect that resolves before the deadline shows the tool and drops the timer', async () => {
    vi.useFakeTimers()
    const doc = installRendererDom(vi.stubGlobal)
    let resolveDetect: (found: AiCliFound[]) => void = () => undefined
    vi.stubGlobal('window', {
      ...(window as unknown as Record<string, unknown>),
      toto: {
        aiClisDetect: () => new Promise<AiCliFound[]>((resolve) => { resolveDetect = resolve }),
        aiClisConnect: vi.fn()
      }
    })
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as Element)
    await act(async () => {
      root?.render(createElement(AiConnectCard, { settings, patch: async () => ({}) as never, variant: 'onboarding' }))
    })
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    await act(async () => {
      resolveDetect([f('claude-cli')])
      await Promise.resolve()
    })
    expect(host.textContent).toContain('claude-cli')
    expect(host.textContent).not.toContain(AI_DETECT_TIMEOUT_COPY)
    expect(vi.getTimerCount()).toBe(0)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_000)
    })
    expect(host.textContent).not.toContain(AI_DETECT_TIMEOUT_COPY)
  })

  it('Connect CLI replaces the timeout notice when the sweep returns a tool', async () => {
    vi.useFakeTimers()
    const doc = installRendererDom(vi.stubGlobal)
    const connect = vi.fn(async () => ({ found: [f('codex-cli')], selected: 'codex-cli' as const }))
    vi.stubGlobal('window', {
      ...(window as unknown as Record<string, unknown>),
      toto: { aiClisDetect: () => new Promise<AiCliFound[]>(() => undefined), aiClisConnect: connect }
    })
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as Element)
    await act(async () => {
      root?.render(createElement(AiConnectCard, { settings, patch: async () => ({}) as never, variant: 'onboarding' }))
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_000)
    })
    expect(host.textContent).toContain(AI_DETECT_TIMEOUT_COPY)
    const button = host.querySelectorAll('button').find((node) => node.textContent.includes('Connect CLI'))
    await act(async () => {
      button?.click()
      await Promise.resolve()
    })
    expect(connect).toHaveBeenCalledTimes(1)
    expect(host.textContent).toContain('codex-cli')
    expect(host.textContent).not.toContain(AI_DETECT_TIMEOUT_COPY)
  })

  it('a failed connect shows one failure line and returns the button', async () => {
    vi.useFakeTimers()
    const doc = installRendererDom(vi.stubGlobal)
    const connect = vi.fn(async () => {
      throw new Error('boom')
    })
    let resolveDetect: (found: AiCliFound[]) => void = () => undefined
    vi.stubGlobal('window', {
      ...(window as unknown as Record<string, unknown>),
      toto: {
        aiClisDetect: () => new Promise<AiCliFound[]>((resolve) => { resolveDetect = resolve }),
        aiClisConnect: connect
      }
    })
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as Element)
    await act(async () => {
      root?.render(createElement(AiConnectCard, { settings, patch: async () => ({}) as never, variant: 'settings' }))
    })
    const button = host.querySelectorAll('button').find((node) => node.textContent.includes('Connect your AI CLIs'))
    await act(async () => {
      button?.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(connect).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Could not connect.')
    await act(async () => {
      resolveDetect([f('claude-cli', { label: 'Claude Code', signedIn: true })])
      await Promise.resolve()
    })
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Could not connect.')
    expect(host.textContent).toContain('Connect your AI CLIs')
    expect(host.textContent).not.toContain('Connecting…')
    expect(button?.getAttribute('aria-busy')).toBe('false')
  })

  it('Connect CLI shows Connecting, then Connected on the status line', async () => {
    vi.useFakeTimers()
    const doc = installRendererDom(vi.stubGlobal)
    let release: (value: { found: AiCliFound[]; selected: null }) => void = () => undefined
    let resolveDetect: (found: AiCliFound[]) => void = () => undefined
    const connect = vi.fn(
      () =>
        new Promise<{ found: AiCliFound[]; selected: null }>((resolve) => {
          release = resolve
        })
    )
    vi.stubGlobal('window', {
      ...(window as unknown as Record<string, unknown>),
      toto: {
        aiClisDetect: () => new Promise<AiCliFound[]>((resolve) => { resolveDetect = resolve }),
        aiClisConnect: connect
      }
    })
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as Element)
    await act(async () => {
      root?.render(createElement(AiConnectCard, { settings, patch: async () => ({}) as never, variant: 'onboarding' }))
    })
    const button = host.querySelectorAll('button').find((node) => node.textContent.includes('Connect CLI'))
    await act(async () => {
      button?.click()
      await Promise.resolve()
    })
    expect(connect).toHaveBeenCalledTimes(1)
    expect(button?.getAttribute('aria-busy')).toBe('true')
    expect(button?.textContent).toBe('Connecting…')
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Connecting…')
    await act(async () => {
      release({
        found: [f('cursor-cli', { askProvider: null, label: 'Cursor', signedIn: true })],
        selected: null
      })
      await Promise.resolve()
    })
    expect(button?.getAttribute('aria-busy')).toBe('false')
    expect(button?.textContent).toBe('Connect CLI')
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Connected')
    const labels = [...host.querySelectorAll('button')].map((node) => node.textContent)
    expect(labels).not.toContain('Use')
    await act(async () => {
      resolveDetect([])
      await Promise.resolve()
    })
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Connected')
    expect(host.textContent).toContain('Cursor')
  })

  it('an empty sweep passed after mount cancels the detect timeout', async () => {
    vi.useFakeTimers()
    const doc = installRendererDom(vi.stubGlobal)
    const detect = vi.fn(() => new Promise<AiCliFound[]>(() => undefined))
    vi.stubGlobal('window', {
      ...(window as unknown as Record<string, unknown>),
      toto: { aiClisDetect: detect, aiClisConnect: vi.fn() }
    })
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as Element)
    const view = (initialFound?: AiCliFound[]): ReturnType<typeof createElement> =>
      createElement(AiConnectCard, {
        settings,
        patch: async () => ({}) as never,
        variant: 'onboarding',
        initialFound
      })
    await act(async () => {
      root?.render(view())
    })
    expect(host.textContent).not.toContain(AI_DETECT_TIMEOUT_COPY)
    await act(async () => {
      root?.render(view([]))
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_000)
    })
    expect(host.textContent).not.toContain(AI_DETECT_TIMEOUT_COPY)
    expect(detect.mock.calls.length).toBeGreaterThan(0)
  })

  it('a new initialFound array with the same tools does not restart detection', async () => {
    vi.useFakeTimers()
    const doc = installRendererDom(vi.stubGlobal)
    const detect = vi.fn(() => new Promise<AiCliFound[]>(() => undefined))
    vi.stubGlobal('window', {
      ...(window as unknown as Record<string, unknown>),
      toto: { aiClisDetect: detect, aiClisConnect: vi.fn() }
    })
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as Element)
    const props = (): {
      settings: typeof settings
      patch: () => Promise<never>
      variant: 'onboarding'
      initialFound: AiCliFound[]
    } => ({
      settings,
      patch: async () => ({}) as never,
      variant: 'onboarding',
      initialFound: [f('claude-cli')]
    })
    await act(async () => {
      root?.render(createElement(AiConnectCard, props()))
    })
    expect(detect).toHaveBeenCalledTimes(1)
    expect(host.textContent).toContain('claude-cli')
    await act(async () => {
      root?.render(createElement(AiConnectCard, props()))
    })
    expect(detect).toHaveBeenCalledTimes(1)
    expect(host.textContent).toContain('claude-cli')
    expect(host.textContent).not.toContain(AI_DETECT_TIMEOUT_COPY)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_000)
    })
    expect(detect).toHaveBeenCalledTimes(1)
    expect(host.textContent).toContain('claude-cli')
    expect(host.textContent).not.toContain(AI_DETECT_TIMEOUT_COPY)
  })

  it('Connect before the deadline is not replaced by the detect timeout', async () => {
    vi.useFakeTimers()
    const doc = installRendererDom(vi.stubGlobal)
    const connect = vi.fn(async () => ({ found: [f('gemini-cli')], selected: 'gemini-cli' as const }))
    vi.stubGlobal('window', {
      ...(window as unknown as Record<string, unknown>),
      toto: { aiClisDetect: () => new Promise<AiCliFound[]>(() => undefined), aiClisConnect: connect }
    })
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as Element)
    await act(async () => {
      root?.render(createElement(AiConnectCard, { settings, patch: async () => ({}) as never, variant: 'onboarding' }))
    })
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    const button = host.querySelectorAll('button').find((node) => node.textContent.includes('Connect CLI'))
    await act(async () => {
      button?.click()
      await Promise.resolve()
    })
    expect(host.textContent).toContain('gemini-cli')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_000)
    })
    expect(host.textContent).toContain('gemini-cli')
    expect(host.textContent).not.toContain(AI_DETECT_TIMEOUT_COPY)
  })
})

describe('Gemini CLI row while the lockdown check is unrecorded', () => {
  it('shows Not available yet and does not offer Use', () => {
    const html = renderToStaticMarkup(
      createElement(AiConnectCard, {
        settings,
        patch: async () => ({}) as never,
        variant: 'settings',
        initialFound: [f('gemini-cli', { label: 'Gemini CLI' })]
      })
    )
    expect(html).toContain('Gemini CLI')
    expect(html).toContain('Not available yet')
    expect(html.replace(/\s+/g, '')).not.toContain('>Use</button>')
  })

  it('does not offer install while the row is held, even when the binary is missing', () => {
    const html = renderToStaticMarkup(
      createElement(AiConnectCard, {
        settings,
        patch: async () => ({}) as never,
        variant: 'settings',
        initialFound: [f('gemini-cli', { label: 'Gemini CLI', installed: false, signedIn: false })]
      })
    )
    expect(html).toContain('Not installed')
    expect(html).not.toContain('Not available yet')
    expect(html).not.toContain('How to install')
    expect(html.replace(/\s+/g, '')).not.toContain('>Use</button>')
  })

  it('stays Not available yet when Gemini was already selected', () => {
    const html = renderToStaticMarkup(
      createElement(AiConnectCard, {
        settings: { ...settings, lastClickedCli: 'gemini-cli', cliConnected: { 'gemini-cli': true } },
        patch: async () => ({}) as never,
        variant: 'settings',
        initialFound: [f('gemini-cli', { label: 'Gemini CLI' })]
      })
    )
    expect(html).toContain('Not available yet')
    expect(html).not.toContain('Ready')
    expect(html.replace(/\s+/g, '')).not.toContain('>Use</button>')
  })

  it('shows the same unavailable state on the onboarding row', () => {
    const html = renderToStaticMarkup(
      createElement(AiConnectCard, {
        settings,
        patch: async () => ({}) as never,
        variant: 'onboarding',
        initialFound: [f('gemini-cli', { label: 'Gemini CLI' })]
      })
    )
    expect(html).toContain('Not available yet')
    expect(html.replace(/\s+/g, '')).not.toContain('>Use</button>')
  })

  it('keeps Claude Code usable on the same card', () => {
    const html = renderToStaticMarkup(
      createElement(AiConnectCard, {
        settings,
        patch: async () => ({}) as never,
        variant: 'settings',
        initialFound: [f('claude-cli', { label: 'Claude Code' }), f('gemini-cli', { label: 'Gemini CLI' })]
      })
    )
    const claudeAt = html.indexOf('data-ai-cli="claude-cli"')
    const geminiAt = html.indexOf('data-ai-cli="gemini-cli"')
    expect(claudeAt).toBeGreaterThan(-1)
    expect(geminiAt).toBeGreaterThan(claudeAt)
    const claude = html.slice(claudeAt, geminiAt).replace(/\s+/g, '')
    const gemini = html.slice(geminiAt).replace(/\s+/g, '')
    expect(claude).toContain('Connected')
    expect(claude).toContain('data-selected="true"')
    expect(claude).not.toContain('>Use</button>')
    expect(gemini).toContain('Notavailableyet')
    expect(gemini).not.toContain('>Use</button>')
    expect(gemini).not.toContain('>Ready<')
  })
})
