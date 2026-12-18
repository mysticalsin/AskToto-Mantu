/**
 * P3 Settings copy polish: the sheet states what a control is, not what it does. These tests pin the
 * state after the cuts: no tab subtitle, one active-mode marker, a distinct badge per mode, plain footer
 * icons, no internal skill wording, and none of the cut explanatory strings anywhere in the rendered Settings
 * tabs. Safety, consent and privacy copy is asserted present so a later cut cannot remove it silently.
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, PublicSettingsSchema, type PublicSettings } from '@shared/ipc'
import { BUILTIN_MODE_LABELS } from '@shared/ipc'
import { PROVIDERS } from '@shared/providers'
import { OverlayChromePicker } from './OverlayChromePicker'
import * as dataRightsCopy from '../features/settings/data-rights-copy'
import * as speechBackupCopy from '../features/settings/speech-backup-copy'
import * as settingsConfirmations from '../features/settings/settings-confirmations'
import * as aiSectionLabels from '../features/settings/ai-section-labels'
import { Settings } from './Settings'

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>()
  return { ...react, useLayoutEffect: react.useEffect }
})

type Tab =
  | 'personalize'
  | 'language'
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
  | 'calendar'
  | 'coach'

function render(tab: Tab | undefined, patch: Partial<PublicSettings> = {}): string {
  const settings = PublicSettingsSchema.parse({
    ...DEFAULT_SETTINGS,
    hasApiKey: false,
    providerReady: false,
    visionReady: false,
    hasKeys: {},
    hasEncryption: true,
    resolvedMeetingsFolder: '',
    ...patch
  })
  return renderToStaticMarkup(
    <Settings
      settings={settings}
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

// window.toto is only touched in effects (not run by static markup) or read lazily; a deep stub covers the rest.
const stub = (): unknown =>
  new Proxy(() => undefined, {
    get: (_t, k) => (k === 'then' ? undefined : stub()),
    apply: () => new Promise(() => {})
  })
beforeEach(() => vi.stubGlobal('window', { navigator: { platform: 'MacIntel' }, toto: stub() }))
afterEach(() => vi.unstubAllGlobals())

const TABS: Tab[] = [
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
]

const TAB_SUBTITLES = [
  'How Métis looks, and what each mode says',
  'Provider, API keys, local model, and thinking mode',
  'What Métis listens to, and how it hears you',
  'Connect Outlook and see today',
  'Where meetings are saved, and how long they stay',
  'Your second brain: meetings, wiki, CRM push, knowledge graph',
  'What Métis can see, record, and send',
  'Your member pass, who you are, and your keybinds',
  'The story, the thanks, and the version'
]

describe('Settings shell', () => {
  it.each(TABS)('%s: no subtitle line under the tab bar', (tab) => {
    const html = render(tab)
    for (const line of TAB_SUBTITLES) expect(html).not.toContain(line)
  })

  it('a saved calendar pane reopens on Meetings', () => {
    vi.stubGlobal('localStorage', { getItem: () => 'calendar', setItem: () => undefined })
    const html = render(undefined)
    expect(html).toMatch(/id="settings-tab-meetings"[^>]*aria-selected="true"/)
    expect(html).not.toContain('settings-tab-calendar')
    expect(html).toContain('Microsoft / Outlook')
  })

  it('footer: Done is the one primary action and does not carry Sign out or Quit', () => {
    const html = render('personalize')
    const footer = html.slice(html.indexOf('<footer'))
    expect(footer).not.toMatch(/lucide-x[" ]/)
    expect(footer).not.toMatch(/lucide-log-out/)
    expect(footer).not.toMatch(/lucide-power/)
    expect(footer).not.toContain('Sign out of Métis')
    expect(footer).not.toMatch(/>\s*Quit\s*</)
    expect(footer.match(/bg-\[var\(--cl-primary\)\]/g)?.length).toBe(1)
    // the header close button keeps the X
    expect(html.slice(0, html.indexOf('<footer'))).toMatch(/lucide-x[" ]/)
  })
})

describe('Coach section in Live assistance', () => {
  it('holds the live coach card, off until the owner turns it on', () => {
    const html = render('coach')
    expect(html).toMatch(/id="settings-tab-modes"[^>]*aria-selected="true"/)
    expect(html).toContain('Live coach')
    expect(html).toContain('How often')
    const coachHtml = html.slice(html.indexOf('Live coach'))
    expect(coachHtml).not.toMatch(/role="switch"[^>]*aria-checked="true"/)
  })
})

describe('Modes', () => {
  const html = render('modes')
  const modesHtml = html.slice(html.indexOf('>Modes<'), html.indexOf('Live coach'))
  const buttons = modesHtml
    .split('<button')
    .filter((b) => b.includes('aria-pressed'))
    .map((b) => b.slice(0, b.indexOf('</button>')))

  it('shows one active marker, on the active row in the list', () => {
    expect(html).not.toContain('This is your active mode')
    expect(html).not.toContain('Previewing')
    // no header pill: the marker must not depend on which mode is selected
    expect(html).not.toMatch(/Active<\/span>/)
    const marked = buttons.filter((b) => /lucide-circle-check/.test(b))
    expect(marked.length).toBe(1)
    expect(marked[0]).toContain('General')
    expect(marked[0]).toContain('(active)')
    expect(buttons.filter((b) => b.includes('(active)')).length).toBe(1)
    const sales = render('modes', { mode: 'sales' })
    const row = sales.split('<button').filter((b) => b.includes('aria-pressed'))
    expect(row.find((b) => b.includes('(active)'))).toContain('Sales')
  })

  it('keeps normal spacing above the next group when the General label is hidden', () => {
    expect(html).toMatch(/mt-2[^>]*><div class="cl-eyebrow[^>]*>Live assist/)
  })

  it('uses an icon for General that differs from the Appearance section icon', () => {
    expect(buttons[0]).not.toMatch(/lucide-sparkles/)
  })

  it('gives every default mode its own badge icon, never a shared letter', () => {
    expect(buttons.length).toBe(Object.keys(BUILTIN_MODE_LABELS).length)
    const icons = buttons.map((b) => b.match(/lucide-[a-z0-9-]+/)?.[0])
    expect(icons.every(Boolean)).toBe(true)
    expect(new Set(icons).size).toBe(icons.length)
  })

  it('drops the built-in-default hint and the internal operator skill paragraph', () => {
    for (const s of ['Using the built-in default', 'Operator skill', 'caveman', '/caveman', 'locked to this']) {
      expect(html).not.toContain(s)
    }
  })

  it('offers reset only when the prompt differs from the default', () => {
    expect(html).not.toContain('Reset to default')
    expect(render('modes', { modePrompts: { general: 'my own prompt' } })).toContain('Reset to default')
  })
})

describe('Language and custom instructions', () => {
  it('Language names each choice by what Métis writes, and says which language summaries use', () => {
    const html = render('language')
    expect(html).toContain('Write answers in')
    expect(html).toContain('Write meeting summaries in')
    expect(html).toContain('Summaries are written in the language spoken in the meeting.')
    expect(render('personalize')).not.toContain('Write answers in')
  })

  it('custom instructions moved from General to AI Models', () => {
    expect(render('ai')).toContain('Blank uses the defaults')
    expect(render('personalize')).not.toContain('Blank uses the defaults')
  })
})

describe('Settings focus: a release build shows the basics and hides administrator settings', () => {
  beforeEach(() => {
    vi.stubEnv('PROD', true)
    vi.stubEnv('DEV', false)
  })
  afterEach(() => vi.unstubAllEnvs())

  it('opens on Meetings with the Advanced group closed (SETFOCUS AC-1)', () => {
    const html = render(undefined)
    expect(html).toMatch(/id="settings-tab-meetings"[^>]*aria-selected="true"/)
    expect(html).toMatch(
      /aria-expanded="false"[^>]*data-settings-advanced-toggle|data-settings-advanced-toggle[^>]*aria-expanded="false"/
    )
    expect(html).not.toContain('id="settings-tab-ai"')
    // What Métis records comes first on Meetings.
    expect(html).toContain('Listen to')
  })

  it('Account shows the seat status, not a licence key field (SETFOCUS AC-8)', () => {
    const html = render('profile')
    expect(html).not.toContain('aria-label="Métis licence key"')
    expect(html).toContain('I have a licence key')
    expect(html).not.toContain('About you')
    expect(html).toContain('Your name and profile')
  })

  it('Privacy keeps the reporting disclosure but not the Operator address or the second licence card', () => {
    const html = render('privacy')
    expect(html).toContain('Organisation reporting')
    expect(html).not.toContain('Operator URL')
    expect(html).not.toContain('Open Operator')
    expect(html).not.toContain('use a licence from IT')
  })

  it('AI Models shows Company AI, not the Cloudflare ids (SETFOCUS AC-9)', () => {
    const html = render('ai')
    expect(html).toContain('Company AI')
    expect(html).not.toContain('Cloudflare account id')
    expect(html).not.toContain('Blank uses the defaults')
    // An instruction already set never becomes invisible.
    expect(render('ai', { systemPrompt: 'Be brief.' })).toContain('Blank uses the defaults')
  })

  it('Connections hides local tools and webhooks', () => {
    expect(render('connections')).not.toContain('Power &amp; integrations')
  })

  it('About offers the switch that brings them back', () => {
    expect(render('about')).toContain('Show administrator settings')
  })
})

/** Strings that were cut or replaced by layout. None may reappear in any rendered Settings tab. */
const CUT = [
  // Modes & Display
  'Edit each mode',
  'How see-through the overlay',
  'Keep Métis at the top center',
  'How Métis sits on the desktop',
  'Applies when Overlay chrome is Bar',
  'Pick the language for live answers',
  'Added to every mode',
  'Import what this mode should know',
  // Privacy
  'Two separate switches',
  'Whether Métis can see your own screen',
  'Whether a new question you type',
  'Status of the OS permissions',
  'Useful for regulated environments',
  // Brain, Calendar, Meetings, About, Identity
  'Open Métis automatically when you sign in',
  'Notify 1 minute before',
  'Connect your work Microsoft account',
  'Preview from your Outlook calendar',
  'The name is the mission',
  'Métis got better because people believed',
  'Activate Métis against your organization',
  'Click any keybind below',
  'Click a shortcut field and press',
  'Used for interview and sales modes',
  'What Métis keeps, where it lives, and how to remove it',
  'Take a copy of what Métis holds',
  'Your meetings and assistants as plain files',
  'An honest estimate of work',
  'Your meeting brain: dashboards',
  'Recent meeting history. Open one',
  'The Intelligence index runs at 06:00',
  'When Métis Local is ready, use it for batch',
  'Push meeting recaps to your pre-sales CRM',
  'Push meeting recaps to Polo Pre-Sales over',
  'Push meeting action items to Plane',
  'Push meeting action items to ClickUp',
  'See how your meetings, people, and topics connect',
  'Links the people, deals, and topics',
  'Refresh the graph automatically',
  'Tasks from a recap',
  'Work items from a recap',
  'Runs while Métis is open',
  'Tap the desk near your',
  'Calibrated and ready',
  'Needs a one-time calibration',
  'Bring your own key from another provider',
  'Operator adds the AI Gateway key',
  'Closed by default',
  'Prefer a raw model',
  'When to use a fast model vs',
  'so you are never stuck',
  'Route to a provider with a free tier',
  'Read each provider',
  'Development preference',
  'Optional on-device AI. Off by default',
  'Use the on-device model for suggestions',
  'What-to-say-next suggestions',
  'Mid-meeting summaries and',
  'Reading what&#x27;s on',
  "Reading what's on",
  'Claude Code and Codex route through your own local install',
  // Internal wording
  'Operator skill',
  'caveman',
  'Your Dust agents (Second Brain retrieval'
]

/** Every tab, in the states that mount the most copy: defaults, keys present, local features and pushes on. */
const COPY_STATES: Array<Partial<PublicSettings>> = [
  {},
  { hasApiKey: true, providerReady: true, hasKeys: { openai: true, anthropic: true } },
  { graphifyEnabled: true, mode: 'sales', modePrompts: { general: 'my own prompt' } },
  { customModes: [{ id: 'mine', label: 'Mine' }], privateView: true, meetingNotifications: true },
  // The states that mount error, warning and in-progress copy rather than the idle card.
  { provider: 'anthropic', hasEncryption: false, hasApiKey: true, providerReady: false },
  { provider: 'cloudflare', localLlm: { enabled: true } as never, hasKeys: { openai: true } },
  { provider: 'anthropic', hasApiKey: true, providerReady: true, visionReady: true }
]

describe('cut copy stays cut', () => {
  // Markup (not source): comments and class names cannot trip it, and text that only exists behind a
  // conditional is reached through the states above. Entities are decoded so an apostrophe matches either form.
  let text = ''
  beforeAll(() => {
    vi.stubGlobal('window', { navigator: { platform: 'MacIntel' }, toto: stub() })
    try {
      text = COPY_STATES.flatMap((patch) => TABS.map((tab) => render(tab, patch)))
        .join('\n')
        .replace(/&#x27;/g, "'")
    } finally {
      vi.unstubAllGlobals()
    }
  })
  // Exported copy: every string a copy module exports, or returns for a handful of representative inputs.
  const strings = (value: unknown, out: string[] = [], depth = 0): string[] => {
    if (typeof value === 'string') out.push(value)
    else if (depth < 4 && value && typeof value === 'object')
      Object.values(value).forEach((v) => strings(v, out, depth + 1))
    return out
  }
  const exported = (mod: Record<string, unknown>): string[] =>
    Object.values(mod).flatMap((v) => {
      if (typeof v !== 'function') return strings(v)
      const results: unknown[] = []
      for (const args of [
        [],
        ['x'],
        ['x', 'y'],
        [{}],
        [1, 'x'],
        [{ ok: true }],
        [{ ok: false, reason: 'x' }],
        [{}, () => 'now']
      ]) {
        try {
          results.push((v as (...a: unknown[]) => unknown)(...args))
        } catch {
          /* needs an input shape this probe does not have */
        }
      }
      return results.flatMap((r) => strings(r))
    })
  const extra = [dataRightsCopy, speechBackupCopy, settingsConfirmations, aiSectionLabels].flatMap((m) =>
    exported(m as Record<string, unknown>)
  )
  it('also covers exported copy', () => {
    expect(extra.length).toBeGreaterThan(40)
  })
  it.each(CUT)('exported copy has no "%s"', (s) => {
    expect(
      extra
        .join('\n')
        .replace(/&#x27;/g, "'")
        .includes(s)
    ).toBe(false)
  })
  it('renders every tab in every state', () => {
    expect(text.length).toBeGreaterThan(50_000)
  })
  it.each(CUT)('no "%s"', (s) => {
    expect(text.includes(s)).toBe(false)
  })
})

describe('safety, consent and privacy copy is kept', () => {
  const privacy = render('privacy')
  it.each([
    'never see it',
    'Private View',
    'Typed questions never capture your screen',
    'getting their consent is on you',
    'Nothing sends itself'
  ])('privacy tab keeps "%s"', (s) => {
    expect(privacy + render('connections')).toContain(s)
  })
})

describe('restored disclosures (review fixes)', () => {
  let privacy = ''
  let brain = ''
  let connections = ''
  let ai = ''
  let meetings = ''
  beforeEach(() => {
    privacy = render('privacy')
    brain = render('intelligence', { graphifyEnabled: true })
    connections = render('connections')
    ai = render('ai')
    meetings = render('meetings')
  })

  it('Private View says it is separate from the bar eye button', () => {
    expect(privacy).toContain('Separate from the eye button on the bar, which only hides Métis in a screen share.')
  })

  it('Conversation memory says On is the default and meeting context is always kept', () => {
    expect(privacy).toContain('On by default.')
    expect(privacy).toContain('During a live meeting, the meeting context is always kept.')
  })

  it('each connection says what it gives the coach', () => {
    expect(connections).toContain('Sends meeting recaps. Nothing sends itself.')
    expect(connections).toContain(
      'One-click MCP connection to Odoo CRM. Post-call push appears automatically once connected.'
    )
    expect(connections).toContain('Gives the coach companies, contacts, deals and notes. Read only.')
    expect(connections).toContain('Gives the coach your reference projects.')
    expect(connections).toContain('Needs endpoint')
    expect(connections).toContain('Gives the coach whatever that server can search.')
    expect(connections).not.toContain('Sends: action items as work items.')
    expect(connections).not.toContain('Sends: action items as tasks.')
  })

  it('Knowledge graph discloses the model call and destination kind before opt-in', () => {
    const off = render('intelligence', { graphifyEnabled: false })
    expect(off).not.toContain('No extra key')
    expect(off).not.toContain('Sends notes to')
    expect(off).toContain('Each rebuild is a model call')
    expect(off).toContain('Claude Code on this device')
    expect(off).toContain('a cloud model with your Claude or OpenAI key')
    expect(brain.match(/Each rebuild is a model call/g)?.length).toBe(1)
  })

  it('Claude Code card: one Connect button, no install note before setup', () => {
    expect(ai).not.toContain('Installs a managed copy if missing')
    expect(ai).not.toContain('Set up automatically')
    expect(ai).toContain('Connect your AI CLIs')
  })

  it('an active connected CLI shows Ready only', () => {
    const active = render('ai', { provider: 'claude-cli', cliConnected: { 'claude-cli': true } })
    expect(active).toContain('Connect your AI CLIs')
    expect(active).not.toContain('data-cli-setup-chip="connected"')
  })

  it('auto-rebuild says when it runs', () => {
    expect(brain).toContain(
      'Updates the graph shortly after you save a note. Turn this off to update only when you select Rebuild now.'
    )
  })

  it('Identity holds Sign out and Quit; other tabs and the footer do not', () => {
    const identity = render('profile')
    const identityBody = identity.slice(0, identity.indexOf('<footer'))
    const footer = identity.slice(identity.indexOf('<footer'))
    expect(identityBody).toContain('Sign out of Métis')
    expect(identityBody).toMatch(/>\s*Quit\s*</)
    expect(identityBody).toMatch(/lucide-log-out/)
    expect(identityBody).toMatch(/lucide-power/)
    expect(footer).not.toContain('Sign out of Métis')
    expect(footer).not.toMatch(/>\s*Quit\s*</)
    const speech = render('audio')
    expect(speech).not.toContain('Sign out of Métis')
    expect(speech).not.toMatch(/>\s*Quit\s*</)
  })

  it('the Appearance section names the bar rest picker How Métis rests', () => {
    expect(render('personalize')).toContain('How Métis rests')
  })

  it('Batch toggle says it only batches extra extracts between the fixed slots', () => {
    expect(brain).toContain('Extra batch extracts between slots')
    expect(brain).not.toContain('Batch index (1')
  })

  it('the Meetings data card is not called Your data, and Privacy does not leave that table open', () => {
    expect(meetings).toContain('Export or erase')
    expect(meetings).not.toContain('>Your data<')
    expect(privacy).not.toContain('>Your data<')
  })

  it('Cloudflare copy is plain words, with no em dash in the AI tab or provider blurbs', () => {
    for (const j of ['Operator platform keys', 'METIS_PROXY_KEY', 'verifyDefaultGatewayPrivacy', 'Operator Keys']) {
      expect(ai.includes(j)).toBe(false)
    }
    expect(ai.includes('\u2014')).toBe(false)
    for (const p of Object.values(PROVIDERS)) expect(p.blurb.includes('\u2014')).toBe(false)
  })

  it('the chrome picker note region is always mounted', () => {
    const html = renderToStaticMarkup(
      <OverlayChromePicker value="hide" placement="top-center" locked={false} onChange={() => {}} />
    )
    expect(html).toContain('aria-live="polite"')
  })

  it('shortcut buttons are named as actions', () => {
    const html = render('shortcuts')
    expect(html).toMatch(/aria-label="Edit [^"]+ shortcut"/)
    expect(html).not.toMatch(/aria-label="[^E][^"]* shortcut"/)
  })

  it('a custom mode named like an Object.prototype member renders with the generic pen icon', () => {
    const html = render('modes', { customModes: [{ id: 'constructor', label: 'Odd one' }] })
    const row = html.split('<button').find((b) => b.includes('Odd one'))
    expect(row).toBeDefined()
    expect(row).toMatch(/lucide-pen-line/)
  })
})
