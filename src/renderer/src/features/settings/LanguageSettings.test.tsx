import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, PublicSettingsSchema, type PublicSettings } from '@shared/ipc'
import { LanguageSettings } from './LanguageSettings'

function render(patch: Partial<PublicSettings> = {}): string {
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
  return renderToStaticMarkup(<LanguageSettings settings={settings} patch={() => undefined} />)
}

describe('Settings focus: one Language section for what you speak and what Métis writes', () => {
  it('names each choice by its outcome, with the help in view', () => {
    const html = render()
    for (const label of [
      'Language spoken in your meetings',
      'Write answers in',
      'Write meeting summaries in',
      'Live translation'
    ]) {
      expect(html, label).toContain(label)
    }
    expect(html).toContain('Leave on Detect automatically if your meetings mix languages.')
    expect(html).toContain('Live reply suggestions always use the language of the person speaking.')
  })

  it('shows which language the summary will use (SETFOCUS AC-10)', () => {
    expect(render()).toContain('Summaries are written in the language spoken in the meeting.')
    expect(render({ outputLanguage: 'English', summaryLanguage: 'auto' })).toContain(
      'Summaries are written in English, like your answers.'
    )
    expect(render({ summaryLanguage: 'French' })).toContain('Summaries are written in French.')
  })

  it('keeps the stored values and option labels the app already uses', () => {
    const html = render()
    // React marks the chosen option with selected="", so match the value and the words, not the whole tag.
    expect(html).toMatch(/<option value="auto"[^>]*>Detect automatically<\/option>/)
    expect(html).toMatch(/<option value="auto"[^>]*>The language of the conversation<\/option>/)
    expect(html).toMatch(/<option value="auto"[^>]*>Same as answers<\/option>/)
  })

  it('locks a managed choice', () => {
    const html = render({ managedKeys: ['summaryLanguage'] })
    expect(html).toMatch(/<select[^>]*disabled=""[^>]*>(?:(?!<\/select>).)*Same as answers/s)
  })
})
