import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, PublicSettingsSchema, type PublicSettings } from '@shared/ipc'
import { MEETING_AUDIO_COPY, MeetingAudioSection } from './MeetingAudioSection'
import { MeetingsTab } from './MeetingsTab'

const DUST_AGENTS = 'Meetings are saved here as notes your Dust agents can read.'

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

  it('shows that saved meetings can be read by Dust agents', () => {
    const html = renderToStaticMarkup(<MeetingsTab settings={settings()} patch={() => Promise.resolve(settings())} />)
    expect(html).toContain(DUST_AGENTS)
    expect(html).toContain('data-section-notice="privacy"')
  })
})
