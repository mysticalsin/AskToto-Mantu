/**
 * Tony's layout: Coach follows Brain, and Calendar lives inside the one Meetings section.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, PublicSettingsSchema, type PublicSettings } from '@shared/ipc'
import { Settings } from '../../components/Settings'

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>()
  return { ...react, useLayoutEffect: react.useEffect }
})

function stub(): unknown {
  return new Proxy(() => undefined, {
    get: (_target, key) => (key === 'then' ? undefined : stub()),
    apply: () => new Promise(() => {})
  })
}

function render(tab?: string): string {
  const settings = PublicSettingsSchema.parse({
    ...DEFAULT_SETTINGS,
    hasApiKey: false,
    providerReady: false,
    visionReady: false,
    hasKeys: {},
    hasEncryption: true,
    resolvedMeetingsFolder: '/sandbox/Meetings',
    azureClientId: '',
    azureTenantId: '',
    azureAllowedDomain: ''
  }) as PublicSettings
  return renderToStaticMarkup(
    <Settings
      settings={settings}
      initialTab={tab as 'meetings' | undefined}
      refreshSettings={async () => {}}
      patch={async () => settings}
      saveKey={async () => {}}
      recoverEncryptedProfile={async () => ({ ok: false })}
      clearKey={async () => {}}
      testKey={async () => ({ ok: true })}
      navigationGuard={{} as never}
    />
  )
}

function tabLabels(html: string): string[] {
  const buttons = html.match(/<button[^>]*role="tab"[^>]*>[\s\S]*?<\/button>/g) ?? []
  return buttons.map((button) => button.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim())
}

describe('Settings layout', () => {
  beforeEach(() => {
    vi.stubGlobal('window', { navigator: { platform: 'MacIntel' }, toto: stub(), localStorage: undefined })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('puts Coach immediately after Brain', () => {
    const labels = tabLabels(render('personalize'))
    expect(labels.join(',')).toContain('Brain,Coach')
  })

  it('has one Meetings section and the calendar controls live there', () => {
    const html = render('meetings')
    const labels = tabLabels(html)
    expect(labels.filter((label) => label === 'Meetings')).toHaveLength(1)
    expect(labels.includes('Calendar')).toBe(false)
    expect(html.includes('settings-tab-calendar')).toBe(false)
    expect(html.includes('Meeting alerts')).toBe(true)
    expect(html.includes('Microsoft / Outlook')).toBe(true)
  })

  it('a saved calendar pane opens Meetings', () => {
    const storage = { getItem: (): string => 'calendar', setItem: (): void => undefined }
    vi.stubGlobal('window', { navigator: { platform: 'MacIntel' }, toto: stub(), localStorage: storage })
    vi.stubGlobal('localStorage', storage)
    const html = render(undefined)
    const selected = html.match(/id="(settings-tab-[a-z]+)"[^>]*aria-selected="true"/)?.[1]
    expect(selected).toBe('settings-tab-meetings')
    expect(html.includes('settings-tab-calendar')).toBe(false)
    expect(html.includes('Microsoft / Outlook')).toBe(true)
  })
})

describe('calendar controls keep their stored keys', () => {
  const calendar = readFileSync(join(__dirname, 'CalendarTab.tsx'), 'utf8')
  const meetings = readFileSync(join(__dirname, 'MeetingsTab.tsx'), 'utf8')

  it('Meetings renders the calendar controls that read and write the old keys', () => {
    for (const key of ['meetingNotifications', 'azureClientId', 'azureTenantId', 'azureAllowedDomain']) {
      expect(calendar.includes(key), key).toBe(true)
    }
    expect(meetings.includes('<CalendarTab')).toBe(true)
    expect(meetings.includes('meetingNotificationsRenamed')).toBe(false)
  })
})
