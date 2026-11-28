import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, PublicSettingsSchema, type PublicSettings } from '@shared/ipc'
import { DEFAULT_MODE_PROMPTS } from '@shared/prompts'
import { readModuleSource } from '../../../../test-helpers/module-source'
import { Settings } from '../../components/Settings'
import { AboutTab } from './AboutTab'
import { ratingsPlacement } from './DiagnosticsSection'
import { IntelligenceTab } from './IntelligenceTab'
import { licenseErrorMessage, LicenseSection } from './LicenseSection'
import { PersonalizeModes } from './PersonalizeModes'
import { searchSettingsTabs } from './settings-tabs'

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>()
  return { ...react, useLayoutEffect: react.useEffect }
})

const stub = (): unknown =>
  new Proxy(() => undefined, {
    get: (_target, key) => (key === 'then' ? undefined : stub()),
    apply: () => new Promise(() => {})
  })

beforeEach(() => vi.stubGlobal('window', { navigator: { platform: 'MacIntel' }, toto: stub() }))
afterEach(() => vi.unstubAllGlobals())

function settings(patch: Partial<PublicSettings> = {}): PublicSettings {
  return PublicSettingsSchema.parse({
    ...DEFAULT_SETTINGS,
    hasApiKey: false,
    providerReady: false,
    visionReady: false,
    hasKeys: {},
    hasEncryption: true,
    resolvedMeetingsFolder: '',
    ...patch
  })
}

type Tab = 'personalize' | 'ai' | 'audio' | 'meetings' | 'intelligence' | 'coach' | 'privacy' | 'profile' | 'about'

function renderTab(tab: Tab): string {
  return renderToStaticMarkup(
    <Settings
      settings={settings()}
      initialTab={tab}
      refreshSettings={async () => {}}
      patch={() => {}}
      saveKey={async () => {}}
      recoverEncryptedProfile={async () => ({ ok: false })}
      clearKey={async () => {}}
      testKey={async () => ({ ok: true })}
      navigationGuard={{} as never}
    />
  )
}

describe('Modes prompt field', () => {
  it('renders the whole Sales prompt without a clipping height', () => {
    const html = renderToStaticMarkup(<PersonalizeModes settings={settings({ mode: 'sales' })} patch={() => {}} />)
    const lastLine = DEFAULT_MODE_PROMPTS.sales.trim().split('\n').pop() ?? ''
    expect(lastLine.length).toBeGreaterThan(40)
    expect(html).toContain(lastLine)
    expect(html).toContain('class="mode-instructions"')
    const field = html.match(/<textarea[^>]*>/)?.[0] ?? ''
    expect(field).not.toMatch(/\bh-44\b/)
    expect(field).not.toMatch(/resize-none/)
    expect(field).not.toMatch(/overflow-hidden/)
    expect(field).toMatch(/field-sizing:content|overflow-y-auto/)
  })
})

describe('Quit and Sign out', () => {
  it('renders Quit and Sign out only on Identity', { timeout: 60_000 }, () => {
    const speech = renderTab('audio')
    const identity = renderTab('profile')
    const speechBody = speech.slice(0, speech.indexOf('<footer'))
    const identityBody = identity.slice(0, identity.indexOf('<footer'))
    expect(speechBody).not.toContain('Sign out of Métis')
    expect(speechBody).not.toMatch(/>\s*Quit\s*</)
    expect(speech).not.toContain('Sign out of Métis')
    expect(speech).not.toMatch(/>\s*Quit\s*</)
    expect(identityBody).toContain('Sign out of Métis')
    expect(identityBody).toMatch(/>\s*Quit\s*</)
    const others: Tab[] = ['personalize', 'ai', 'meetings', 'intelligence', 'coach', 'privacy', 'about']
    for (const tab of others) {
      const html = renderTab(tab)
      expect(html, tab).not.toContain('Sign out of Métis')
      expect(html, tab).not.toMatch(/>\s*Quit\s*</)
    }
  })
})

describe('Identity account', () => {
  it('shows Dust sign-in and today\'s agenda on Identity', () => {
    const html = renderTab('profile')
    expect(html).toContain('Sign in to Dust')
    expect(html).toContain('Today&#x27;s agenda')
    expect(html).toContain('data-agent-status="searching"')
  })
})

describe('settings copy that should leave the tabs', () => {
  it('does not render CLI Integration or the license-server deploy sentence', () => {
    const ai = renderTab('ai')
    expect(ai).not.toContain('CLI Integration')
    expect(ai).toContain('AI from your CLI')
    const license = renderToStaticMarkup(<LicenseSection settings={settings()} patch={() => {}} />)
    expect(license).not.toContain('deployed a license server')
    expect(license).toContain('locks this device out')
    expect(licenseErrorMessage('network')).toContain('license server')
  })

  it('finds the renamed CLI section and the merged Connections section from search', () => {
    expect(searchSettingsTabs('AI from your CLI').map((tab) => tab.id)).toContain('ai')
    expect(searchSettingsTabs('Connections').map((tab) => tab.id)).toContain('intelligence')
  })
})

describe('Intelligence connections', () => {
  it('merges connector cards into one section and gives every row an icon', () => {
    const tab = readModuleSource(__dirname, './IntelligenceTab').text
    const body = tab.slice(tab.indexOf('export function IntelligenceTab'), tab.indexOf('export function OperatorMcp'))
    expect(body).toContain('title="Connections"')
    expect(body).not.toContain('title="Polo Pre-Sales"')
    expect(body).not.toContain('title="Plane"')
    expect(body).not.toContain('title="ClickUp"')
    const html = renderToStaticMarkup(<IntelligenceTab settings={settings()} patch={() => {}} />)
    const rows = [...html.matchAll(/data-connection-row="([^"]+)"/g)]
    expect(rows.map((row) => row[1])).toEqual(['bidstack', 'plane', 'clickup'])
    for (const row of rows) {
      const start = row.index ?? 0
      const next = html.indexOf('data-connection-row=', start + 1)
      const slice = html.slice(start, next === -1 ? start + 800 : next)
      expect(slice, row[1]).toMatch(/<svg/)
    }
  })
})

describe('ratings placement', () => {
  const rated = {
    answers: 0,
    ttftP50Ms: null,
    ttftP95Ms: null,
    answerP50Ms: null,
    answerP95Ms: null,
    acceptance: { up: 1, down: 0, rate: 1 },
    failures: 0,
    fallbacks: 0,
    tokensIn: 0,
    tokensOut: 0,
    byProvider: {},
    brainConsolidationPasses: 0
  }

  it('hides an empty or still-loading panel and keeps a headed block once someone has rated', () => {
    expect(ratingsPlacement(null, false)).toBe('hide')
    expect(ratingsPlacement({ ...rated, acceptance: { up: 0, down: 0, rate: null } }, false)).toBe('hide')
    expect(ratingsPlacement(rated, false)).toBe('show')
    expect(ratingsPlacement({ ...rated, answers: 2 }, false)).toBe('show')
    expect(ratingsPlacement(rated, true)).toBe('error')
    expect(ratingsPlacement(null, true)).toBe('error')
  })
})

describe('About', () => {
  it('has no orphan sentence between Updates and the next heading, and Why Métis is one sentence', () => {
    const diagnostics = readModuleSource(__dirname, './DiagnosticsSection').text
    expect(diagnostics).not.toContain('No data yet')
    const html = renderToStaticMarkup(<AboutTab />)
    expect(html).not.toContain('No data yet')
    expect(html).not.toContain('Greek goddess')
    expect(html).toContain(
      'Métis is named for wise timing, and it listens with you so the right words are within reach.'
    )
    const story = html.slice(html.indexOf('Why'), html.indexOf('Thanks'))
    const sentences = story
      .replace(/<[^>]+>/g, ' ')
      .split(/[.!?](?:\s|$)/)
      .map((part) => part.trim())
      .filter((part) => part.length > 40)
    expect(sentences).toHaveLength(1)
  })
})

describe('dimmed search tabs', () => {
  it('uses a token colour instead of opacity', () => {
    const root = readModuleSource(__dirname, './SettingsRoot').text
    expect(root).not.toContain('opacity-40')
    expect(root).toContain('var(--color-ink-3)')
  })
})
