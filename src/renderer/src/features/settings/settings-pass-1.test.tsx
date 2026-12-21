import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, PublicSettingsSchema, type PublicSettings } from '@shared/ipc'
import { DEFAULT_MODE_PROMPTS } from '@shared/prompts'
import { readModuleSource } from '../../../../test-helpers/module-source'
import { Settings } from '../../components/Settings'
import { AboutTab } from './AboutTab'
import { ratingsPlacement } from './DiagnosticsSection'
import { IntelligenceTab } from './IntelligenceTab'
import { PersonalizeModes } from './PersonalizeModes'
import { searchSettingsTabs } from './settings-tabs'
import { ADVANCED_OPEN_KEY } from './settings-visibility'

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

type Tab =
  | 'personalize'
  | 'profile'
  | 'modes'
  | 'ai'
  | 'connections'
  | 'intelligence'
  | 'audio'
  | 'meetings'
  | 'shortcuts'
  | 'privacy'
  | 'about'
  | 'coach'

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
    const field = html.match(/<textarea[^>]*>/)?.[0] ?? ''
    expect(field).not.toMatch(/\bh-44\b/)
    expect(field).not.toMatch(/resize-none/)
    expect(field).not.toMatch(/overflow-hidden/)
    expect(field).toMatch(/field-sizing:content|overflow-y-auto/)
  })
})

describe('Quit and Sign out', () => {
  it('renders Quit and Sign out only on Account', { timeout: 60_000 }, () => {
    const speech = renderTab('audio')
    const account = renderTab('profile')
    const speechBody = speech.slice(0, speech.indexOf('<footer'))
    const accountBody = account.slice(0, account.indexOf('<footer'))
    expect(speechBody).not.toContain('Sign out of Métis')
    expect(speechBody).not.toMatch(/>\s*Quit\s*</)
    expect(speech).not.toContain('Sign out of Métis')
    expect(speech).not.toMatch(/>\s*Quit\s*</)
    expect(accountBody).toContain('Sign out of Métis')
    expect(accountBody).toMatch(/>\s*Quit\s*</)
    const others: Tab[] = [
      'personalize',
      'modes',
      'ai',
      'connections',
      'intelligence',
      'audio',
      'meetings',
      'shortcuts',
      'privacy',
      'about'
    ]
    for (const tab of others) {
      const html = renderTab(tab)
      expect(html, tab).not.toContain('Sign out of Métis')
      expect(html, tab).not.toMatch(/>\s*Quit\s*</)
    }
  })
})

describe('settings copy that should leave the tabs', () => {
  it('does not render CLI Integration or a Settings license section', () => {
    const ai = renderTab('ai')
    expect(ai).not.toContain('CLI Integration')
    expect(ai).toContain('AI from your CLI')
    const profile = renderTab('profile')
    expect(profile).not.toContain('locks this device out')
    expect(profile).not.toContain('License server URL')
  })

  it('finds the renamed CLI section and the Connections section from search', () => {
    expect(searchSettingsTabs('AI from your CLI').map((tab) => tab.id)).toContain('ai')
    expect(searchSettingsTabs('Connections').map((tab) => tab.id)).toContain('connections')
  })
})

describe('Intelligence connections', () => {
  it('merges connector cards into one section and gives every row an icon', () => {
    const tab = readModuleSource(__dirname, './IntelligenceTab').text
    const section = readModuleSource(__dirname, './BrainConnectionsSection').text
    expect(tab).toContain('<BrainConnectionsSection')
    expect(tab).not.toContain('title="Connections"')
    expect(section.match(/title="Connections"/g)).toHaveLength(1)
    expect(section).not.toContain('title="Plane"')
    expect(section).not.toContain('title="ClickUp"')
    const html = renderToStaticMarkup(<IntelligenceTab settings={settings()} patch={() => {}} />)
    const rows = [...html.matchAll(/data-connection-row="([^"]+)"/g)]
    expect(rows.map((row) => row[1])).toEqual(['bidstack', 'odoo', 'hubspot', 'spotlight-ref', 'pipedream', 'custom'])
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
  it('has no orphan sentence between Updates and the next heading, and Why Métis names the Titaness', () => {
    const diagnostics = readModuleSource(__dirname, './DiagnosticsSection').text
    expect(diagnostics).not.toContain('No data yet')
    const html = renderToStaticMarkup(<AboutTab />)
    expect(html).not.toContain('No data yet')
    expect(html).not.toContain('Greek goddess')
    expect(html).not.toContain('wise timing')
    expect(html).toContain('Titaness of wisdom and deep counsel')
    expect(html).toContain('wise counsel')
    expect(html).toContain('cunning intelligence')
    expect(html).toContain('quiet adviser')
    const story = html.slice(html.indexOf('Why'), html.indexOf('Thanks'))
    const sentences = story
      .replace(/<[^>]+>/g, ' ')
      .split(/[.!?](?:\s|$)/)
      .map((part) => part.trim())
      .filter((part) => part.length > 40)
    expect(sentences).toHaveLength(5)
  })
})

describe('Brain history control', () => {
  it('names the saved-meetings control History', () => {
    const html = renderToStaticMarkup(<IntelligenceTab settings={settings()} patch={() => {}} />)
    expect(html).not.toContain('Open full history')
    expect(html).not.toContain('Open History')
    expect(html).toMatch(/>\s*History\s*<\/button>/)
  })
})

describe('dimmed search tabs', () => {
  it('uses a token colour instead of opacity', () => {
    const root = readModuleSource(__dirname, './SettingsSidebar').text
    expect(root).not.toContain('opacity-40')
    expect(root).toContain('var(--color-ink-3)')
  })
})

describe('Settings left sidebar rail and focused sections', () => {
  it('renders a vertical sidebar tablist with all 12 sections and supports vertical + horizontal arrow keys', () => {
    // With the Advanced group open (as remembered from an earlier visit), the sidebar lists every section.
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => (key === ADVANCED_OPEN_KEY ? '1' : null),
      setItem: () => undefined
    })
    const html = renderTab('personalize')
    expect(html).toContain('role="tablist"')
    expect(html).toContain('aria-orientation="vertical"')
    expect(html).toContain('w-[188px]')
    expect(html).toContain('data-settings-report-issue="header"')
    expect(html).toContain('data-settings-report-issue="sidebar"')
    expect(html).toContain('Report issue')
    expect(html).toContain('Report issue / idea')
    expect(html).toContain('data-settings-advanced-toggle')
    for (const id of [
      'personalize',
      'language',
      'profile',
      'modes',
      'ai',
      'connections',
      'intelligence',
      'audio',
      'meetings',
      'shortcuts',
      'privacy',
      'about'
    ]) {
      expect(html, id).toContain(`id="settings-tab-${id}"`)
    }
    const root = readModuleSource(__dirname, './SettingsSidebar').text
    expect(root).toContain("e.key === 'ArrowDown'")
    expect(root).toContain("e.key === 'ArrowUp'")
    expect(root).toContain("e.key === 'ArrowRight'")
    expect(root).toContain("e.key === 'ArrowLeft'")
  })

  it('splits Connections and Intelligence into distinct low-scroll sections', () => {
    const connections = renderTab('connections')
    expect(connections).toContain('data-connection-row="pipedream"')
    expect(connections).toContain('data-connection-row="odoo"')
    expect(connections).not.toContain('Brain consolidation')
    expect(connections).not.toContain('Published wiki (Dust-readable)')

    const intelligence = renderTab('intelligence')
    expect(intelligence).toContain('Brain consolidation')
    expect(intelligence).toContain('Published wiki (Dust-readable)')
    expect(intelligence).not.toContain('data-connection-row="pipedream"')
    expect(intelligence).not.toContain('data-connection-row="odoo"')
  })
})
