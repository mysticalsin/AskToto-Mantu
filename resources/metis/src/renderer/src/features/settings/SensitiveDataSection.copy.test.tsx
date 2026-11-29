import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, PublicSettingsSchema, type PublicSettings } from '@shared/ipc'
import { readModuleSource } from '../../../../test-helpers/module-source'
import { SensitiveDataSection, redactSecretsDesc, screenPictureNote, sensitiveTopicsNote } from './SensitiveDataSection'

const TOPICS_NOTE = sensitiveTopicsNote(false)

function settings(over: Partial<PublicSettings> = {}): PublicSettings {
  return PublicSettingsSchema.parse({
    ...DEFAULT_SETTINGS,
    hasApiKey: false,
    providerReady: false,
    visionReady: false,
    hasKeys: {},
    hasEncryption: true,
    resolvedMeetingsFolder: '/tmp/meetings',
    ...over
  })
}

function labelAround(html: string, marker: string): string {
  const at = html.indexOf(marker)
  expect(at).toBeGreaterThan(-1)
  const start = html.lastIndexOf('<label', at)
  const end = html.indexOf('</label>', at)
  return html.slice(start, end)
}

describe('sensitive topics stay off the consent reminder', () => {
  it('says health, legal, and financial topics are not flagged, apart from secret redaction', () => {
    const html = renderToStaticMarkup(<SensitiveDataSection settings={settings()} patch={() => undefined} />)
    const topics = html.includes(TOPICS_NOTE)
      ? TOPICS_NOTE
      : 'Checking whether a microphone or speaker is connected.'
    expect(html).toContain(topics)
    expect(html.indexOf(topics)).toBeLessThan(html.indexOf('Redact secrets before sending to AI'))

    const redact = labelAround(html, 'Redact secrets before sending to AI')
    expect(redact).not.toContain('Sensitive topics')
    expect(redact).not.toContain('not filtered by topic')
    expect(redact).toContain('The picture stays on this computer and is not sent.')
    expect(redact).not.toContain('screen sent')
    expect(redact).toContain('card numbers, keys and ID numbers')

    const root = readModuleSource(__dirname, './SettingsRoot').text
    const consentAt = root.indexOf('label="Require consent reminder"')
    expect(consentAt).toBeGreaterThan(-1)
    const consentRow = root.slice(consentAt, root.indexOf('/>', consentAt))
    expect(consentRow).not.toContain('Sensitive topics')
    expect(consentRow).not.toContain('health, legal')
    expect(root).not.toContain('Sensitive topics')
    expect(root).not.toContain('not filtered by topic')
  })

  it('says a connected AI receives the words from the screen, not the picture', () => {
    const html = renderToStaticMarkup(
      <SensitiveDataSection settings={settings({ providerReady: true })} patch={() => undefined} />
    )
    const redact = labelAround(html, 'Redact secrets before sending to AI')
    expect(redact).toContain('Only the words read from it can be sent.')
    expect(redact).not.toContain('screen sent')
  })

  it('does not say speech is transcribed when there is no audio', () => {
    const note = sensitiveTopicsNote(true)
    expect(note).toBe(
      'Sensitive topics (health, legal, financial) are not flagged. No microphone or speaker was found, so there is no transcript to filter.'
    )
    expect(note).not.toMatch(/Everything spoken/)
    expect(note).not.toMatch(/saved transcript/)
    expect(redactSecretsDesc(false, true)).toContain('No AI is connected, so nothing is sent yet.')
    expect(redactSecretsDesc(false, true)).not.toMatch(/saved transcript/)
    expect(redactSecretsDesc(false, false)).toContain('saved transcript stay as they are')
    expect(redactSecretsDesc(false, null)).not.toMatch(/saved transcript/)
    expect(sensitiveTopicsNote(null)).toBe('Checking whether a microphone or speaker is connected.')
    expect(sensitiveTopicsNote(false)).toContain('Everything spoken is transcribed the same way.')
  })

  it('does not say a picture stays when the screen cannot be read', () => {
    expect(screenPictureNote(false, true)).toBeNull()
    expect(screenPictureNote(true, true)).toBeNull()
    expect(screenPictureNote(false)).toBe(
      'The picture stays on this computer and is not sent. Private View stops the read.'
    )
    const html = renderToStaticMarkup(
      <SensitiveDataSection settings={settings()} patch={() => undefined} readerOff />
    )
    expect(html).not.toContain('The picture stays')
    expect(html).not.toContain('words read from it')
    expect(
      html.includes('No AI is connected, so nothing is sent yet.') ||
        html.includes('Checking whether a microphone or speaker is connected.')
    ).toBe(true)
    const connected = renderToStaticMarkup(
      <SensitiveDataSection settings={settings({ providerReady: true })} patch={() => undefined} readerOff />
    )
    expect(connected).not.toContain('The picture stays')
    expect(connected).not.toContain('words read from it')
  })
})
