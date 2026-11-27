import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>()
  return { ...react, useLayoutEffect: react.useEffect }
})
import { DEFAULT_SETTINGS, PublicSettingsSchema, type PublicSettings } from '@shared/ipc'
import { readModuleSource } from '../../../../test-helpers/module-source'
import { IntelligenceTab } from './IntelligenceTab'
import { searchSettingsTabs } from './settings-tabs'

// FRI-02: named index slots follow the machine's own time zone, so Settings must not name a fixed one.
// UX-08: the schedule stays the value row. The toggle keeps its label and does not repeat that row
// or mention a model or token use.

const ESSAY = [
  'Named slots stay 06:00, 12:00, and 18:00 local time.',
  'The named 06:00 / 12:00 / 18:00 local-time index still runs.',
  'higher token use',
  'LLM extract',
  'extra consolidation pass'
] as const

const SWITCH_LABEL = 'Extra batch extracts between slots'

function consolidationSource(text: string): string {
  const marker = '<Section title="Brain consolidation"'
  const start = text.indexOf(marker)
  if (start < 0) throw new Error('Brain consolidation section missing from IntelligenceTab')
  const next = text.indexOf('<Section ', start + marker.length)
  if (next < 0) throw new Error('Brain consolidation section has no following section')
  return text.slice(start, next)
}

function consolidationToggle(section: string): string {
  const start = section.indexOf('<ToggleRow')
  const end = section.indexOf('/>', start)
  if (start < 0 || end < 0) throw new Error('Brain consolidation toggle missing')
  return section.slice(start, end + 2)
}

function settings(patch: Partial<PublicSettings> = {}): PublicSettings {
  return PublicSettingsSchema.parse({
    ...DEFAULT_SETTINGS,
    hasApiKey: false,
    providerReady: false,
    visionReady: false,
    hasKeys: {},
    hasEncryption: true,
    resolvedMeetingsFolder: '',
    ...patch,
    brainConsolidation: {
      ...DEFAULT_SETTINGS.brainConsolidation,
      ...(patch.brainConsolidation ?? {})
    }
  })
}

function consolidationHtml(html: string): string {
  const start = html.indexOf('>Brain consolidation<')
  const end = html.indexOf('>Published wiki')
  if (start < 0 || end <= start) throw new Error('rendered Brain consolidation section bounds missing')
  const close = html.lastIndexOf('</section>', end)
  if (close < start) throw new Error('rendered Brain consolidation section does not close')
  return html.slice(start, close + '</section>'.length)
}

function renderedConsolidation(patch: Partial<PublicSettings> = {}): string {
  return consolidationHtml(renderToStaticMarkup(<IntelligenceTab settings={settings(patch)} patch={() => {}} />))
}

function expectPassOptions(html: string, maxPassesPerDay: number): void {
  for (const n of [1, 2, 3, 4]) {
    const option =
      n === maxPassesPerDay
        ? `<option value="${n}" selected="">${n}</option>`
        : `<option value="${n}">${n}</option>`
    expect(html).toContain(option)
  }
}

function ariaLabels(html: string): string[] {
  return [...html.matchAll(/aria-label="([^"]*)"/g)].map((match) => match[1])
}

function expectScheduleOnly(html: string): void {
  expect(html).toContain('Index runs')
  expect(html).toContain('06:00 · 12:00 · 18:00 local time')
  expect(html).toContain(SWITCH_LABEL)
  expect(html).not.toContain('Named slots stay')
  expect(html).not.toContain('06:00 / 12:00 / 18:00')
  expect(html).not.toContain('extra consolidation pass')
  expect(html).not.toMatch(/token/i)
  expect(html).not.toMatch(/\bLLM\b/i)
  expect(ariaLabels(html)).toEqual([SWITCH_LABEL])
}

const stub = (): unknown =>
  new Proxy(() => undefined, {
    get: (_target, key) => (key === 'then' ? undefined : stub()),
    apply: () => new Promise(() => {})
  })

describe('Brain consolidation copy says local time', () => {
  const { text } = readModuleSource(__dirname, './IntelligenceTab')
  const section = consolidationSource(text)

  it('keeps the local-time row and drops the essay, including LLM and token use', () => {
    expect(text).not.toContain('America/Toronto')
    expect(text).not.toMatch(/token use/i)
    expect(text).not.toMatch(/\bLLM\b/i)
    expect(section).toContain('Index runs')
    expect(section).toContain('06:00 · 12:00 · 18:00 local time')
    expect(section).toContain(SWITCH_LABEL)
    expect(section).toContain('Max passes per day')
    expect(consolidationToggle(section)).not.toContain('desc')
    for (const line of ESSAY) expect(section).not.toContain(line)
    expect(section).not.toContain('06:00, 12:00, and 18:00')
    expect(section).not.toContain('06:00 / 12:00 / 18:00')
    expect(section).not.toMatch(/\bLLM\b/i)
    expect(section).not.toMatch(/token/i)
  })

  it('finds the Brain tab by "local time" and no longer by the old zone', () => {
    expect(searchSettingsTabs('local time').map((tab) => tab.id)).toContain('intelligence')
    expect(searchSettingsTabs('america/toronto')).toEqual([])
  })
})

describe('Brain consolidation rendered section', () => {
  beforeEach(() => {
    vi.stubGlobal('window', { navigator: { platform: 'MacIntel' }, toto: stub() })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it.each([
    ['on', true, 2],
    ['off', false, 2],
    ['one extra pass', true, 1],
    ['four extra passes', true, 4]
  ] as const)('shows the schedule once when the toggle is %s', (_name, enabled, maxPassesPerDay) => {
    const html = renderedConsolidation({
      brainConsolidation: { enabled, maxPassesPerDay, preferLocal: false }
    })
    expectScheduleOnly(html)
    if (enabled) {
      expect(html).toContain('Max passes per day')
      expectPassOptions(html, maxPassesPerDay)
    } else {
      expect(html).not.toContain('Max passes per day')
      expect(html).not.toContain('<select')
    }
  })

  it('keeps the row and label when the organization locks the toggle', () => {
    const html = renderedConsolidation({
      managedKeys: ['brainConsolidation'],
      brainConsolidation: { enabled: false, maxPassesPerDay: 1, preferLocal: false }
    })
    expectScheduleOnly(html)
    expect(html).toContain('Managed by your organization')
    expect(html).toMatch(/<button[^>]*disabled/)
  })

  it('uses the same section on Windows and macOS', () => {
    const patch: Partial<PublicSettings> = {
      brainConsolidation: { enabled: false, maxPassesPerDay: 1, preferLocal: false }
    }
    vi.stubGlobal('window', { navigator: { platform: 'Win32' }, toto: stub() })
    const windows = renderedConsolidation(patch)
    vi.stubGlobal('window', { navigator: { platform: 'MacIntel' }, toto: stub() })
    const mac = renderedConsolidation(patch)
    expect(windows).toBe(mac)
    expectScheduleOnly(windows)
  })

  it('stays free of the essay when reduced motion is requested', () => {
    vi.stubGlobal('window', {
      navigator: { platform: 'MacIntel' },
      matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
      toto: stub()
    })
    const html = renderedConsolidation({
      brainConsolidation: { enabled: true, maxPassesPerDay: 1, preferLocal: false }
    })
    expectScheduleOnly(html)
    expect(html).not.toMatch(/prefers-reduced-motion|animate-/)
  })

  it('does not invent an essay when the pass count is outside 1 to 4', () => {
    const broken = settings({
      brainConsolidation: { enabled: true, maxPassesPerDay: 2, preferLocal: false }
    })
    const html = renderToStaticMarkup(
      <IntelligenceTab
        settings={{
          ...broken,
          brainConsolidation: { enabled: true, maxPassesPerDay: 0 as never, preferLocal: false }
        }}
        patch={() => {}}
      />
    )
    const section = consolidationHtml(html)
    expectScheduleOnly(section)
    expect(section).toContain('Max passes per day')
    expect(section).not.toContain('selected=')
    expectPassOptions(section, 0)
  })
})
