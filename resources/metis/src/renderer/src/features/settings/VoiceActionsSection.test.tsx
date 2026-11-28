import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../components/CaptureRightRow', () => ({
  useAudioDeviceCounts: () => ({ input: 1, output: 0 })
}))
import type { PublicSettings } from '@shared/ipc'
import { DEFAULT_VOICE_ACTIONS_SETTINGS } from '@shared/voice-actions-settings'
import { VoiceActionsSection } from './VoiceActionsSection'

const VOICE_OFF = 'Turn on Voice actions above to use spoken conversations.'
const CONVERSATION_OFF = 'Turn on continuous conversation below to start a spoken conversation.'
const REASON_ID = 'voice-actions-conversation-reason'

function render(voice: { enabled: boolean; conversationEnabled: boolean }, managedKeys: string[] = []): string {
  const settings = {
    managedKeys,
    enterpriseLive: { managed: false, inferenceMode: 'legacy', summaryOnly: false },
    voiceActions: {
      ...DEFAULT_VOICE_ACTIONS_SETTINGS,
      enabled: voice.enabled,
      conversation: { enabled: voice.conversationEnabled }
    }
  } as unknown as PublicSettings
  return renderToStaticMarkup(createElement(VoiceActionsSection, { settings, patch: () => undefined, windows: false }))
}

function startButton(html: string): string {
  return html.match(/<button\b[^>]*data-metis-conversation-start[^>]*>/)?.[0] ?? ''
}

describe('Voice actions disabled reasons', () => {
  it('explains that spoken conversation stays off until Voice actions are turned on', () => {
    const html = render({ enabled: false, conversationEnabled: false })
    const start = startButton(html)

    expect(html).toContain(VOICE_OFF)
    expect(html).toContain(`id="${REASON_ID}"`)
    expect(html).toContain(`aria-describedby="${REASON_ID}"`)
    expect(start).toMatch(/\sdisabled(?:=|>|\s)/)
    expect(html).not.toContain(CONVERSATION_OFF)
  })

  it('explains that a conversation starts only after continuous conversation is turned on', () => {
    const html = render({ enabled: true, conversationEnabled: false })
    const start = startButton(html)

    expect(html).toContain(CONVERSATION_OFF)
    expect(html).toContain(`aria-describedby="${REASON_ID}"`)
    expect(start).toMatch(/\sdisabled(?:=|>|\s)/)
    expect(html).not.toContain(VOICE_OFF)
  })
})
