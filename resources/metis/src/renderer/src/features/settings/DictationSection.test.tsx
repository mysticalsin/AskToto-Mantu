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
  return renderToStaticMarkup(
    createElement(DictationSection, {
      settings,
      patch: () => undefined,
      windows: false,
      audioInputs: 1
    })
  )
}

const MIC = 'No microphone was found, so dictation cannot hear you.'
const BROKER = 'Cloud speech is not set up, so dictation cannot hear you.'

function renderWith(
  options: { enabled?: boolean; audioInputs?: number; audioOutputs?: number; broker?: boolean } = {}
): string {
  const settings = {
    managedKeys: [] as string[],
    enterpriseLive: { managed: false, inferenceMode: 'legacy', summaryOnly: false },
    brokerSpeech: options.broker
      ? { transport: 'broker-v1', engine: 'deepgram-nova3' }
      : { transport: 'legacy', engine: 'unconfigured' },
    voiceActions: {
      ...DEFAULT_VOICE_ACTIONS_SETTINGS,
      dictation: { ...DEFAULT_DICTATION_SETTINGS, enabled: options.enabled === true }
    }
  } as unknown as PublicSettings
  return renderToStaticMarkup(
    createElement(DictationSection, {
      settings,
      patch: () => undefined,
      windows: false,
      audioInputs: options.audioInputs,
      audioOutputs: options.audioOutputs
    })
  )
}

describe('Dictation hears only through a real microphone and the broker', () => {
  it('keeps the missing microphone sentence as an error and does not claim the test heard anyone', () => {
    const html = renderWith({ enabled: true, audioInputs: 0, audioOutputs: 0 })
    expect(html).toContain(MIC)
    expect(html).toContain('data-section-notice="error"')
    expect(html).not.toContain('Try it here')
    expect(html).not.toContain('Change dictation shortcut')
    expect(html).not.toContain('Test dictation')
    expect(html).not.toContain('this test cannot hear you.')
    expect(html).not.toContain(BROKER)
    expect(html).not.toContain('data-dictation-broker="missing"')
    expect(html).not.toContain('so these stay off')
    expect(html).not.toContain('cannot keep one ready')
    expect(html).not.toContain('>No microphone was found.<')
    expect(html).not.toContain('from what you say')
    expect(html).not.toContain('press it once to start')
    expect(html).not.toContain('id="dictation-language"')
    expect(html).not.toContain('id="dictation-insert-mode"')
    expect(html).not.toContain('dictation-paste-apps')
    expect(html).not.toContain('Play a sound when dictation starts and stops')
    expect(html).toContain('No microphone was found, so nothing new can be dictated.')
    expect(html).toMatch(/aria-checked="false"[^>]*aria-label="Remember what I dictate on this computer"[^>]*disabled=""/)
    expect(html).not.toContain('Press once to start, again to stop')
    expect(html).not.toContain('Keep the microphone ready for a few seconds')
    expect(html).not.toContain('gets your words right')
    expect(html).not.toContain('Off until you turn it on.')
    expect(html).not.toContain('Your words appear')
    expect(html).toContain('They wait until a microphone is connected.')
    expect(html).not.toContain('when it listens and when it types')
  })

  it('does not say dictation types words before the microphone list is known', () => {
    const html = renderWith({ enabled: true })
    expect(html).toContain('Checking whether a microphone is connected.')
    expect(html).not.toContain('types your words')
    expect(html).not.toContain('when it listens and when it types')
  })

  it('says when cloud speech is not set up, and the test does not invite a sentence', () => {
    const html = renderWith({ enabled: true, audioInputs: 1 })
    expect(html).toContain(BROKER)
    expect(html).toContain('data-dictation-broker="missing"')
    expect(html).toContain('Cloud speech is not set up, so this test cannot hear you.')
    expect(html).not.toContain('Your words appear')
    expect(html).not.toContain('data-section-notice="error"')
  })

  it('invites a real try only when a microphone and the broker are both ready', () => {
    const html = renderWith({ enabled: true, audioInputs: 1, broker: true })
    expect(html).not.toContain(BROKER)
    expect(html).toContain('Your words appear')
    expect(html).toContain('Press once to start, again to stop')
    expect(html).toContain('Keep the microphone ready for a few seconds')
  })
})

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
