import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, PublicSettingsSchema, type PublicSettings } from '@shared/ipc'
import { M365ConnectSection } from './M365ConnectSection'
import { MEETING_AUDIO_COPY, MeetingAudioSection } from './MeetingAudioSection'
import { MeetingsTab, meetingsFolderNotice } from './MeetingsTab'

const DUST_AGENTS = meetingsFolderNotice(true, false)
const M365_SCOPE = 'Sign in to Microsoft 365 with read-only access. Ask does not use it in this version.'

function settings(): PublicSettings {
  return PublicSettingsSchema.parse({
    ...DEFAULT_SETTINGS,
    hasApiKey: false,
    providerReady: false,
    visionReady: false,
    hasKeys: {},
    hasEncryption: true,
    resolvedMeetingsFolder: '/tmp/meetings'
  })
}

describe('privacy disclosures stay on the section', () => {
  it('shows the short-lived meeting audio copy', () => {
    const html = renderToStaticMarkup(<MeetingAudioSection settings={settings()} patch={() => undefined} />)
    expect(html).toContain(MEETING_AUDIO_COPY.desc)
    expect(html).toContain('data-section-notice="privacy"')
    expect(html).toContain(MEETING_AUDIO_COPY.detail)
  })

  it('says encrypted meetings stay unreadable until a copy is published', () => {
    const html = renderToStaticMarkup(<MeetingsTab settings={settings()} patch={() => Promise.resolve(settings())} />)
    expect(html).toContain(DUST_AGENTS)
    expect(html).toContain('data-section-notice="privacy"')
  })

  it('shows the Microsoft 365 read-only scope before status loads', () => {
    const html = renderToStaticMarkup(<M365ConnectSection />)
    expect(html).toContain(M365_SCOPE)
    expect(html).toContain('data-section-notice="privacy"')
  })
})
