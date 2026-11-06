/**
 * P3 Settings copy polish: the sheet states what a control is, not what it does. These tests pin the
 * state after the cuts: no tab subtitle, one active-mode marker, a distinct badge per mode, plain footer
 * icons, no internal skill wording, and none of the cut explanatory strings anywhere in the Settings
 * sources. Safety, consent and privacy copy is asserted present so a later cut cannot remove it silently.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, PublicSettingsSchema, type PublicSettings } from '@shared/ipc'
import { BUILTIN_MODE_LABELS } from '@shared/ipc'
import { Settings } from './Settings'

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>()
  return { ...react, useLayoutEffect: react.useEffect }
})

type Tab = 'personalize' | 'ai' | 'audio' | 'calendar' | 'meetings' | 'intelligence' | 'privacy' | 'profile' | 'about'

function render(tab: Tab, patch: Partial<PublicSettings> = {}): string {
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
  'ai',
  'audio',
  'calendar',
  'meetings',
  'intelligence',
  'privacy',
  'profile',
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

  it('footer: Log out and Quit do not use the close X glyph; Done is the one primary action', () => {
    const html = render('personalize')
    const footer = html.slice(html.indexOf('<footer'))
    expect(footer).not.toMatch(/lucide-x[" ]/)
    expect(footer).toMatch(/lucide-log-out/)
    expect(footer).toMatch(/lucide-power/)
    expect(footer.match(/bg-\[var\(--cl-primary\)\]/g)?.length).toBe(1)
    // the header close button keeps the X
    expect(html.slice(0, html.indexOf('<footer'))).toMatch(/lucide-x[" ]/)
  })
})

describe('Modes', () => {
  const html = render('personalize')
  const buttons = html
    .split('<button')
    .filter((b) => b.includes('aria-pressed'))
    .map((b) => b.slice(0, b.indexOf('</button>')))

  it('shows one active marker', () => {
    expect(html).not.toContain('This is your active mode')
    expect(html).not.toContain('Previewing')
    expect(html.match(/Active<\/span>/g)?.length ?? 0).toBe(1)
    expect(buttons.some((b) => /lucide-circle-check/.test(b))).toBe(false)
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
    expect(render('personalize', { modePrompts: { general: 'my own prompt' } })).toContain('Reset to default')
  })
})

describe('Language and custom instructions', () => {
  it('labels two selects instead of explaining them', () => {
    const html = render('personalize')
    expect(html).toContain('Live answers')
    expect(html).toContain('Saved summary')
    expect(html).toContain('Blank uses the defaults')
  })
})

/** Strings that were cut or replaced by layout. None may reappear in any Settings source file. */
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

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name)
    if (e.isDirectory()) return sources(full)
    return /\.tsx?$/.test(e.name) && !/\.test\./.test(e.name) ? [full] : []
  })
}

describe('cut copy stays cut', () => {
  const text = [
    ...sources(join(__dirname, '..', 'features', 'settings')),
    ...sources(join(__dirname, '..', 'features', 'suggestions'))
  ]
    .map((f) => readFileSync(f, 'utf8'))
    .join('\n')
    // comments may quote the old wording to explain a change
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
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
    'Nothing is sent or changed',
    'Nothing sends itself'
  ])('privacy tab keeps "%s"', (s) => {
    expect(privacy + render('intelligence')).toContain(s)
  })
})
