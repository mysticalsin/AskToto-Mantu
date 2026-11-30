import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, PublicSettingsSchema, type PublicSettings } from '@shared/ipc'
import { DEFAULT_DICTATION_SETTINGS } from '@shared/dictation-options'
import { DEFAULT_VOICE_ACTIONS_SETTINGS } from '@shared/voice-actions-settings'
import { AudioTab } from './AudioTab'
import { DictationSection } from './DictationSection'
import { DICTATION_COPY } from './dictation-section-model'
import { Shortcuts } from './Shortcuts'

const REASON =
  'Turn on Dictation above to configure language, hold mode, warm mic, cue tone, learning, and per-app paste rules.'
const REASON_ID = 'dictation-off-reason'

function render(
  enabled: boolean,
  overrides: { voiceEnabled?: boolean; sameChord?: boolean } = {}
): string {
  const chord = overrides.sameChord
    ? DEFAULT_VOICE_ACTIONS_SETTINGS.holdChord
    : DEFAULT_DICTATION_SETTINGS.chord
  const settings = {
    managedKeys: [] as string[],
    enterpriseLive: { managed: false, inferenceMode: 'legacy', summaryOnly: false },
    voiceActions: {
      ...DEFAULT_VOICE_ACTIONS_SETTINGS,
      enabled: overrides.voiceEnabled ?? false,
      dictation: { ...DEFAULT_DICTATION_SETTINGS, enabled, chord }
    }
  } as unknown as PublicSettings
  return renderToStaticMarkup(createElement(DictationSection, { settings, patch: () => undefined, windows: false }))
}

describe('Dictation disabled reason', () => {
  it('explains why language, hold mode, warm mic, cue tone, learning, and paste are off', () => {
    const html = render(false)
    const language = html.match(/<select\b[^>]*id="dictation-language"[^>]*>/)?.[0] ?? ''
    const insert = html.match(/<select\b[^>]*id="dictation-insert-mode"[^>]*>/)?.[0] ?? ''

    expect(html).toContain(REASON)
    expect(html).toContain(`id="${REASON_ID}"`)
    expect(language).toMatch(/\sdisabled(?:=|>|\s)/)
    expect(language).toContain(REASON_ID)
    expect(insert).toContain(REASON_ID)
    expect(html).toContain(`aria-describedby="${REASON_ID}"`)
  })
})

describe('Unified Speak to write (Dictation) behavior', () => {
  it('suppresses shortcut clash warning when voiceActions is off and shows it when voiceActions is on', () => {
    const offClash = render(true, { voiceEnabled: false, sameChord: true })
    expect(offClash).not.toContain(DICTATION_COPY.clash)

    const onClash = render(true, { voiceEnabled: true, sameChord: true })
    expect(onClash).toContain(DICTATION_COPY.clash)
  })

  it('shows unified Speak to write row in Shortcuts and hides Voice actions row when disabled', () => {
    const base = {
      shortcuts: {},
      voiceActions: { ...DEFAULT_VOICE_ACTIONS_SETTINGS, enabled: false }
    } as unknown as PublicSettings
    const hiddenVoice = renderToStaticMarkup(createElement(Shortcuts, { settings: base, patch: () => undefined }))
    expect(hiddenVoice).toContain('data-dictation-shortcut-row')
    expect(hiddenVoice).toContain('Speak to write (Dictation)')
    expect(hiddenVoice).not.toContain('data-voice-shortcut-row')

    const enabledVoice = renderToStaticMarkup(
      createElement(Shortcuts, {
        settings: {
          ...base,
          voiceActions: { ...DEFAULT_VOICE_ACTIONS_SETTINGS, enabled: true }
        } as unknown as PublicSettings,
        patch: () => undefined
      })
    )
    expect(enabledVoice).toContain('data-dictation-shortcut-row')
    expect(enabledVoice).toContain('data-voice-shortcut-row')
  })

  it('orders Speech engine before Speak to write (Dictation) in AudioTab and omits Voice actions', () => {
    const prevWin = (globalThis as { window?: unknown }).window
    ;(globalThis as { window?: unknown }).window = { toto: {} }
    try {
      const fullSettings = PublicSettingsSchema.parse({
        ...DEFAULT_SETTINGS,
        hasApiKey: false,
        providerReady: false,
        visionReady: false,
        hasKeys: {},
        hasEncryption: true,
        resolvedMeetingsFolder: ''
      })
      const html = renderToStaticMarkup(
        createElement(AudioTab, {
          settings: fullSettings,
          patch: async () => fullSettings,
          refreshSettings: async () => undefined
        })
      )
      const engineIdx = html.indexOf('Speech engine')
      const speakIdx = html.indexOf(DICTATION_COPY.title)
      expect(engineIdx).toBeGreaterThan(-1)
      expect(speakIdx).toBeGreaterThan(engineIdx)
      expect(html).not.toContain('Use voice actions')
    } finally {
      if (prevWin === undefined) delete (globalThis as { window?: unknown }).window
      else (globalThis as { window?: unknown }).window = prevWin
    }
  })
})
