import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, PublicSettingsSchema, type PublicSettings } from '@shared/ipc'
import { M365ConnectSection } from './M365ConnectSection'
import { MEETING_AUDIO_COPY, MeetingAudioSection } from './MeetingAudioSection'
import {
  MeetingsTab,
  encryptionCoverageNote,
  meetingsAlwaysSaved,
  meetingsFolderNotice,
  NEW_MEETINGS_ENCRYPTED,
  teamFolderIntro
} from './MeetingsTab'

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
    const known = html.includes(MEETING_AUDIO_COPY.desc) && html.includes(MEETING_AUDIO_COPY.detail)
    const checking = html.includes('Checking whether a microphone or speaker is connected.')
    expect(known || checking).toBe(true)
    expect(html).toContain('data-section-notice="privacy"')
  })

  it('does not mark meetings as saved when this computer has no audio', () => {
    expect(meetingsAlwaysSaved(true)).toEqual({
      title: 'No meeting to save',
      body: 'No microphone or speaker was found, so there is no meeting to write to the folder above.',
      marked: false
    })
    expect(meetingsAlwaysSaved(true).title).not.toContain('always saved')
    expect(meetingsAlwaysSaved(null).body).toBe('Checking whether a microphone or speaker is connected.')
    expect(meetingsAlwaysSaved(null).title).not.toContain('always saved')
    expect(meetingsAlwaysSaved(false).marked).toBe(true)
    expect(meetingsAlwaysSaved(false).body).toContain('written to the folder above')
  })

  it('does not say new meetings are encrypted when this computer has no audio', () => {
    const absent = encryptionCoverageNote(true)
    expect(absent.marked).toBe(false)
    expect(absent.text).toContain('no new meeting to encrypt')
    expect(absent.text).not.toContain('New meetings are encrypted')
    expect(encryptionCoverageNote(true, null).text).not.toContain('saved before')
    expect(encryptionCoverageNote(true, 0).text).not.toContain('saved before')
    expect(encryptionCoverageNote(true, 2).text).toContain('saved before')
    expect(encryptionCoverageNote(false)).toEqual({ text: NEW_MEETINGS_ENCRYPTED, marked: true })
  })

  it('does not say your own meetings stay above when none can be saved', () => {
    const note = teamFolderIntro(true)
    expect(note).toBe(
      "Add a folder of someone else's meetings. Métis reads those transcripts and labels them with the folder name."
    )
    expect(note).not.toContain('Your own meetings stay')
    expect(teamFolderIntro(true, 0)).toContain('Nothing is read until a folder is added.')
    expect(teamFolderIntro(true, 0)).not.toContain('reads those transcripts')
    expect(teamFolderIntro(false)).toContain('Your own meetings stay in the folder above.')
  })

  it('does not say meetings are saved here when this computer has no audio', () => {
    const note = meetingsFolderNotice(true, false, true)
    expect(note).toBe(
      'No microphone or speaker was found, so there is no meeting to save here. Dust cannot read this folder until you publish a copy in Settings → Brain.'
    )
    expect(note).not.toContain('Meetings are saved here')
    expect(meetingsFolderNotice(true, false)).toBe(DUST_AGENTS)
  })

  it('says encrypted meetings stay unreadable until a copy is published', () => {
    const html = renderToStaticMarkup(<MeetingsTab settings={settings()} patch={() => Promise.resolve(settings())} />)
    const known = html.includes(DUST_AGENTS)
    const checking = html.includes('Checking whether a microphone or speaker is connected.')
    expect(known || checking).toBe(true)
    expect(html).toContain('data-section-notice="privacy"')
  })

  it('shows the Microsoft 365 read-only scope before status loads', () => {
    const html = renderToStaticMarkup(<M365ConnectSection />)
    expect(html).toContain(M365_SCOPE)
    expect(html).toContain('data-section-notice="privacy"')
  })
})
