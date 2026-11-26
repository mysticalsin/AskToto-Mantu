import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { DEFAULT_DICTATION_SETTINGS } from '@shared/dictation-options'
import { DEFAULT_VOICE_ACTIONS_SETTINGS } from '@shared/voice-actions-settings'
import { DictationSection } from './DictationSection'

const REASON =
  'Turn on Dictation above to configure language, hold mode, warm mic, cue tone, learning, and per-app paste rules.'
const REASON_ID = 'dictation-off-reason'

function render(enabled: boolean): string {
  const settings = {
    managedKeys: [] as string[],
    enterpriseLive: { managed: false, inferenceMode: 'legacy', summaryOnly: false },
    voiceActions: {
      ...DEFAULT_VOICE_ACTIONS_SETTINGS,
      dictation: { ...DEFAULT_DICTATION_SETTINGS, enabled }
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
