import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, PublicSettingsSchema, type PublicSettings } from '@shared/ipc'
import { TEAMS_NOTICE_TEXT } from '@shared/teams-chat-notice'
import { CalendarTab } from './CalendarTab'

const PUBLIC_EXTRAS = {
  hasApiKey: false,
  providerReady: false,
  visionReady: false,
  hasKeys: {},
  hasEncryption: true,
  resolvedMeetingsFolder: ''
}

function settingsFrom(patch: Record<string, unknown> = {}, omit: string[] = []): PublicSettings {
  const raw: Record<string, unknown> = { ...DEFAULT_SETTINGS, ...PUBLIC_EXTRAS, ...patch }
  for (const key of omit) delete raw[key]
  return PublicSettingsSchema.parse(raw)
}

function renderTab(settings: PublicSettings): string {
  return renderToStaticMarkup(createElement(CalendarTab, { settings, patch: () => undefined }))
}

function switchOpen(html: string): string {
  const needle = 'aria-label="Tell the Teams meeting chat"'
  const at = html.indexOf(needle)
  if (at < 0) throw new Error('missing Teams notice switch')
  const start = html.lastIndexOf('<button', at)
  return html.slice(start, html.indexOf('>', at))
}

function hintLabel(html: string): string {
  const key = 'aria-label="'
  const labels: string[] = []
  let from = 0
  while (from < html.length) {
    const at = html.indexOf(key, from)
    if (at < 0) break
    const start = at + key.length
    const end = html.indexOf('"', start)
    labels.push(html.slice(start, end).replaceAll('&quot;', '"').replaceAll('&#x27;', "'"))
    from = end + 1
  }
  const hint = labels.find((label) => label.includes('by default'))
  if (!hint) throw new Error(`no default hint in ${labels.join(' | ')}`)
  return hint
}

describe('Calendar Teams notice', () => {
  it('shows a new profile on, with the posted sentence in the accessible name', () => {
    const html = renderTab(settingsFrom({}, ['teamsChatNotice', 'teamsChatNoticeSetByUser']))
    const hint = hintLabel(html)
    expect(hint).toContain('On by default')
    expect(hint).toContain(TEAMS_NOTICE_TEXT)
    expect(hint).not.toContain('Off by default')
    expect(hint).toBe(
      'On by default. When you start Listen and the call window shows a Teams meeting from your calendar, ' +
        `Métis posts the Mantu recording and consent notice ("${TEAMS_NOTICE_TEXT}") with your selected language in that meeting's chat, as you. ` +
        'Once per meeting. Needs the ChatMessage.Send permission for the Métis app. ' +
        'If the call cannot be matched, nothing is posted and Métis tells you.'
    )
    const open = switchOpen(html)
    expect(open).toContain('role="switch"')
    expect(open).toContain('type="button"')
    expect(open).toContain('aria-checked="true"')
    expect(open).toContain('aria-label="Tell the Teams meeting chat"')
    expect(open).not.toContain('disabled')
    expect(html).toContain(TEAMS_NOTICE_TEXT)
    expect(html).toContain('opacity-0')
  })

  it('shows an explicit off as off, and still says the notice is on by default', () => {
    const html = renderTab(settingsFrom({ teamsChatNotice: false, teamsChatNoticeSetByUser: true }))
    expect(switchOpen(html)).toContain('aria-checked="false"')
    expect(hintLabel(html)).toContain('On by default')
    expect(hintLabel(html)).toContain(TEAMS_NOTICE_TEXT)
  })

  it('shows a managed off as off and disabled on macOS and Windows settings alike', () => {
    const html = renderTab(settingsFrom({ teamsChatNotice: false, managedKeys: ['teamsChatNotice'] }))
    const open = switchOpen(html)
    expect(open).toContain('role="switch"')
    expect(open).toContain('aria-checked="false"')
    expect(open).toContain('disabled')
    expect(hintLabel(html)).toContain('On by default')
    expect(hintLabel(html)).toContain('Métis is recording this call.')
    expect(html).toContain('Managed by your organization')
  })
})

describe('Join the call as Métis', () => {
  const service = { teamsPresenceUrl: 'https://presence.acme.test', teamsPresenceScope: 'api://presence/.default' }

  it('promises nothing while the service address or scope is empty', () => {
    expect(renderTab(settingsFrom())).not.toContain('Join the call as Métis')
    expect(renderTab(settingsFrom({ ...service, teamsPresenceUrl: ' ' }))).not.toContain('Join the call as Métis')
    expect(renderTab(settingsFrom({ ...service, teamsPresenceScope: '' }))).not.toContain('Join the call as Métis')
  })

  it('shows the locked row once the service is set', () => {
    expect(renderTab(settingsFrom(service))).toContain('Join the call as Métis')
  })

  it('promises a join only for Teams, the one kind of call the service can join', () => {
    const html = renderTab(settingsFrom(service))
    expect(html).toContain('Microsoft Teams')
    expect(html).not.toContain('Zoom, Google Meet, and other meetings as a visible participant')
  })
})
