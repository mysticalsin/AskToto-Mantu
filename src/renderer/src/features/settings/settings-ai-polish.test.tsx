/**
 * Settings → AI polish: one CLI entry point, one API-key sentence.
 * The Claude/Codex picker and the second storage paragraph are the bugs these tests pin.
 */
import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AiCliFound } from '@shared/ai-clis'
import type { CliProviderId } from '@shared/ask-routing'
import { DEFAULT_SETTINGS, PublicSettingsSchema, type PublicSettings } from '@shared/ipc'
import { readModuleSource } from '../../../../test-helpers/module-source'
import { installRendererDom } from '../../components/AiConnectCard.dom.test'
import { AiConnectCard } from '../../components/AiConnectCard'
vi.mock('../../lib/keys', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/keys')>()),
  isWindows: false
}))

import { ApiKeyOne } from './ApiKeyOne'

const FALLBACK = 'If it reaches its usage limit, Métis switches to your other login, then to company AI.'
const SHORT =
  'Stored encrypted on this device and sent only to its provider. ' +
  'If a key does not show whose it is, Métis tries it with OpenAI, DeepSeek and Mistral.'

const aiSource = readModuleSource(__dirname, './AiSection').text
const dustSource = readModuleSource(__dirname, '../dust-signin/DustSignInCard').text

const row = (key: AiCliFound['key'], over: Partial<AiCliFound> = {}): AiCliFound => ({
  key,
  label:
    key === 'claude-cli'
      ? 'Claude Code'
      : key === 'codex-cli'
        ? 'Codex'
        : key === 'gemini-cli'
          ? 'Gemini CLI'
          : key === 'cursor-cli'
            ? 'Cursor agent'
            : key === 'dust-cli'
              ? 'Dust'
              : 'Grok',
  installed: true,
  signedIn: true,
  askProvider: key === 'cursor-cli' || key === 'grok-cli' || key === 'dust-cli' ? null : (key as CliProviderId),
  installHow: 'npm install -g example-cli',
  ...over
})

function cardHtml(
  found: AiCliFound[],
  over: {
    lastClickedCli?: string | null
    cliConnected?: Record<string, boolean>
    allowedProviders?: string[] | null
    managedKeys?: string[]
  } = {}
): string {
  return renderToStaticMarkup(
    createElement(AiConnectCard, {
      settings: {
        lastClickedCli: null,
        cliConnected: {},
        allowedProviders: null,
        managedKeys: [],
        ...over
      },
      patch: async () => ({}) as never,
      variant: 'settings',
      initialFound: found
    })
  )
}

function li(html: string, key: string): string {
  const match = html.match(new RegExp(`<li[^>]*data-ai-cli="${key}"[\\s\\S]*?</li>`))
  return match?.[0] ?? ''
}

function useFirstButton(html: string, label: string): string {
  const match = html.match(new RegExp(`<button[^>]*aria-label="Use ${label} first"[^>]*>[\\s\\S]*?</button>`))
  return match?.[0] ?? ''
}

function keyHtml(over: Partial<PublicSettings> = {}): string {
  const settings = PublicSettingsSchema.parse({
    ...DEFAULT_SETTINGS,
    hasApiKey: false,
    providerReady: false,
    visionReady: false,
    hasKeys: {},
    hasEncryption: true,
    masterKeyInKeychain: true,
    resolvedMeetingsFolder: '',
    ...over
  })
  return renderToStaticMarkup(
    createElement(ApiKeyOne, {
      settings,
      saveKey: async () => undefined,
      clearKey: async () => undefined,
      testKey: async () => ({ ok: true }),
      patch: () => undefined,
      recoverEncryptedProfile: async () => ({ ok: true }),
      confirmRemove: null,
      onArmRemove: () => undefined,
      onCancelRemove: () => undefined
    })
  )
}

describe('Settings AI polish source', () => {
  it('drops the separate CLI picker and the duplicate login notice', () => {
    const cli = aiSource.slice(aiSource.indexOf('function CliIntegration'))
    expect(aiSource).not.toContain('AskSourceNote')
    expect(aiSource).not.toContain('Where answers come from')
    expect(aiSource).not.toContain('This uses your local CLI login')
    expect(aiSource).not.toContain('noticeDismissed')
    expect(cli).not.toContain('border-[var(--cl-primary)]/30')
    expect(aiSource).toContain('title="AI from your CLI"')
    expect(aiSource).toContain('aria-label="Provider priority"')
    expect(aiSource).toContain('<AiConnectCard')
    const priorityAt = aiSource.indexOf('aria-label="Provider priority"')
    const priority = aiSource.slice(priorityAt, priorityAt + 900)
    expect(priority).toContain('motion-reduce:transition-none')
    const beforePriority = aiSource.slice(
      aiSource.indexOf('aria-label="Provider priority"') - 500,
      aiSource.indexOf('aria-label="Provider priority"')
    )
    expect(beforePriority).not.toContain('rounded-[10px]')
  })

  it('gives the Dust card the same padding as the other AI cards', () => {
    expect(dustSource).toContain('cl-card')
    expect(dustSource).toContain('px-4 py-4')
    expect(dustSource).not.toContain('bg-white/[0.02] p-3')
  })
})

describe('Use first lives on each detected CLI row', () => {
  const both = [row('claude-cli'), row('codex-cli')]

  it('marks the connected login and puts one fallback line under the list', () => {
    const page = cardHtml(both, {
      lastClickedCli: 'claude-cli',
      cliConnected: { 'claude-cli': true, 'codex-cli': true }
    })
    const claude = useFirstButton(page, 'Claude Code')
    const codex = useFirstButton(page, 'Codex')
    expect(claude).toContain('aria-pressed="true"')
    expect(claude).toContain('motion-reduce:transition-none')
    expect(claude).toContain('>Use first<')
    expect(codex).toContain('aria-pressed="false"')
    expect(codex).not.toMatch(/\sdisabled=""/)
    expect(page.match(/If it reaches its usage limit/g)?.length).toBe(1)
    expect(page).toContain(FALLBACK)
    expect(li(page, 'claude-cli')).not.toContain(FALLBACK)
    expect(page).not.toContain('Where answers come from')
    expect(page).not.toContain('This uses your local CLI login')
    expect(page).not.toMatch(/API key|[\u2013\u2014]/)
  })

  it('follows the other login when that one is first', () => {
    const page = cardHtml(both, {
      lastClickedCli: 'codex-cli',
      cliConnected: { 'claude-cli': true, 'codex-cli': true }
    })
    expect(useFirstButton(page, 'Codex')).toContain('aria-pressed="true"')
    expect(useFirstButton(page, 'Claude Code')).toContain('aria-pressed="false"')
  })

  it('offers Use first on a signed-in tool before settings have saved a connection', () => {
    const page = cardHtml(both, {})
    expect(useFirstButton(page, 'Claude Code')).toContain('aria-pressed="true"')
    expect(useFirstButton(page, 'Codex')).toContain('aria-pressed="false"')
    expect(page).not.toContain(FALLBACK)
  })

  it('hides Use first when a tool cannot answer', () => {
    const page = cardHtml([
      row('claude-cli'),
      row('codex-cli', { signedIn: false }),
      row('cursor-cli', { installed: false, signedIn: false }),
      row('grok-cli'),
      row('dust-cli'),
      row('gemini-cli')
    ])
    expect(useFirstButton(page, 'Claude Code')).toContain('Use first')
    expect(li(page, 'codex-cli')).not.toContain('Use first')
    expect(li(page, 'cursor-cli')).not.toContain('Use first')
    expect(li(page, 'grok-cli')).not.toContain('Use first')
    expect(li(page, 'dust-cli')).not.toContain('Use first')
    expect(li(page, 'gemini-cli')).not.toContain('Use first')
    expect(li(page, 'codex-cli')).toContain('Found, sign-in needed')
  })

  it('hides Use first when the organization blocks that CLI', () => {
    const page = cardHtml([row('claude-cli'), row('codex-cli')], {
      allowedProviders: ['codex-cli'],
      lastClickedCli: 'codex-cli',
      cliConnected: { 'codex-cli': true }
    })
    expect(li(page, 'claude-cli')).not.toContain('Use first')
    expect(li(page, 'claude-cli')).toContain('Restricted by your organization')
    expect(useFirstButton(page, 'Codex')).toContain('aria-pressed="true"')
  })

  it('disables Use first when the provider is managed', () => {
    const page = cardHtml(both, {
      managedKeys: ['provider'],
      lastClickedCli: 'claude-cli',
      cliConnected: { 'claude-cli': true, 'codex-cli': true }
    })
    expect(useFirstButton(page, 'Claude Code')).toMatch(/\sdisabled=""/)
    expect(useFirstButton(page, 'Codex')).toMatch(/\sdisabled=""/)
    expect(page).toContain('motion-reduce:transition-none')
  })

  it('shows nothing to choose when the sweep is empty or still running', () => {
    expect(cardHtml([])).not.toContain('Use first')
    expect(cardHtml([])).not.toContain(FALLBACK)
    const pending = renderToStaticMarkup(
      createElement(AiConnectCard, {
        settings: {
          lastClickedCli: 'claude-cli',
          cliConnected: { 'claude-cli': true },
          allowedProviders: null,
          managedKeys: []
        },
        patch: async () => ({}) as never,
        variant: 'settings'
      })
    )
    expect(pending).not.toContain('Use first')
    expect(pending).not.toContain(FALLBACK)
    expect(pending.match(/<button/g)?.length).toBe(1)
    expect(pending).not.toContain('<h2')
    expect(cardHtml([])).not.toContain('<h2')
  })

  it('does not name Use first from a blank label', () => {
    const blank = cardHtml([row('claude-cli', { label: '   ' }), row('codex-cli', { label: '' })])
    expect(blank).not.toContain('aria-label="Use    first"')
    expect(blank).not.toContain('aria-label="Use  first"')
    expect(blank).not.toContain('>Use first<')
    const named = cardHtml([row('codex-cli')])
    expect(useFirstButton(named, 'Codex')).toContain('Use first')
  })
})

describe('Use first writes the same choice the old picker wrote', () => {
  let root: Root | null = null

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    vi.unstubAllGlobals()
  })

  const found = [row('claude-cli'), row('codex-cli')]

  async function show(
    settings: {
      lastClickedCli: 'claude-cli' | 'codex-cli' | null
      cliConnected: Record<string, boolean>
    },
    patch: (next: unknown) => Promise<unknown>
  ): Promise<HTMLElement> {
    const doc = installRendererDom(vi.stubGlobal)
    vi.stubGlobal('window', {
      ...(window as unknown as Record<string, unknown>),
      toto: { aiClisDetect: () => new Promise<AiCliFound[]>(() => undefined), aiClisConnect: vi.fn() }
    })
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as Element)
    const view = (): ReactElement =>
      createElement(AiConnectCard, {
        settings: { ...settings, allowedProviders: null, managedKeys: [] },
        patch: patch as never,
        variant: 'settings',
        initialFound: found
      })
    await act(async () => {
      root?.render(view())
    })
    return host as unknown as HTMLElement
  }

  function button(host: HTMLElement, label: string): HTMLElement | undefined {
    return [...host.querySelectorAll('button')].find((node) => node.getAttribute('aria-label') === `Use ${label} first`)
  }

  it('selects Codex without clearing the Claude connection', async () => {
    const patch = vi.fn(async (next: unknown) => next)
    const host = await show(
      { lastClickedCli: 'claude-cli', cliConnected: { 'claude-cli': true, 'codex-cli': true } },
      patch
    )
    await act(async () => {
      button(host, 'Codex')?.click()
      await Promise.resolve()
    })
    expect(patch).toHaveBeenCalledTimes(1)
    expect(patch).toHaveBeenCalledWith({
      provider: 'codex-cli',
      lastClickedCli: 'codex-cli',
      cliConnected: { 'codex-cli': true }
    })
    const sent = JSON.stringify(patch.mock.calls[0]?.[0])
    expect(sent).not.toContain('"claude-cli":false')
  })

  it('does not write again when that login is already first', async () => {
    const patch = vi.fn(async (next: unknown) => next)
    const host = await show({ lastClickedCli: 'claude-cli', cliConnected: { 'claude-cli': true } }, patch)
    expect(button(host, 'Claude Code')).toBeTruthy()
    await act(async () => {
      button(host, 'Claude Code')?.click()
      await Promise.resolve()
    })
    expect(patch).not.toHaveBeenCalled()
  })

  it('keeps a Use first click that lands while connect is still running', async () => {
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
    await act(async () => {
      root?.render(
        createElement(AiConnectCard, {
          settings: {
            lastClickedCli: 'claude-cli',
            cliConnected: { 'claude-cli': true, 'codex-cli': true },
            allowedProviders: null,
            managedKeys: []
          },
          patch: async () => ({}) as never,
          variant: 'settings',
          initialFound: found
        })
      )
    })
    const connect = [...host.querySelectorAll('button')].find((node) =>
      node.textContent?.includes('Connect your AI CLIs')
    )
    await act(async () => {
      connect?.click()
      await Promise.resolve()
    })
    await act(async () => {
      button(host as unknown as HTMLElement, 'Codex')?.click()
      await Promise.resolve()
    })
    await act(async () => {
      release({ found, selected: 'claude-cli' })
      await Promise.resolve()
    })
    expect(button(host as unknown as HTMLElement, 'Codex')?.getAttribute('aria-pressed')).toBe('true')
  })
})

describe('API keys explain storage once', () => {
  it('puts the short line under the title and the other-software line inside Learn more', () => {
    const html = keyHtml()
    expect(html).toContain(SHORT)
    expect(html).not.toContain('Stored encrypted on this device. Sent only to that provider.')
    const details = html.match(/<details[\s\S]*<\/details>/)?.[0] ?? ''
    expect(details).toContain('Learn more')
    expect(details).toContain('other software running as you')
    expect(details).toContain('login Keychain')
    const outside = html.replace(details, '')
    expect(outside).not.toContain('other software running as you')
    expect(outside).not.toContain('login Keychain')
    expect(outside.match(/Stored encrypted on this device/g)?.length).toBe(1)
  })

  it('does not claim encryption when the profile cannot encrypt', () => {
    const html = keyHtml({ hasEncryption: false, masterKeyInKeychain: false })
    expect(html).toMatch(/data-section-notice="privacy">Stored locally \(encryption unavailable\)\./)
    expect(html).not.toMatch(/data-section-notice="privacy">Stored encrypted/)
    expect(html).not.toContain(SHORT)
    expect(html).not.toContain('Learn more')
    expect(html).not.toContain('other software running as you')
  })

  it('keeps a file-keystore Mac honest inside Learn more, not as a second paragraph', () => {
    const html = keyHtml({ masterKeyInKeychain: false })
    const details = html.match(/<details[\s\S]*<\/details>/)?.[0] ?? ''
    expect(html).toContain(SHORT)
    expect(details).toContain('could read it')
    expect(details).not.toContain('login Keychain')
    expect(html.replace(details, '')).not.toContain('could read it')
  })
})
