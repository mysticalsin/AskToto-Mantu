import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../../test-helpers/module-source'
import { SpeechSlotControl } from './SpeechSlotControl'

const base = {
  asrEngine: 'parakeet' as const,
  brokerSpeech: { transport: 'legacy' as const, engine: 'unconfigured' as const },
  managedKeys: [] as string[],
  enterpriseLive: { managed: false, inferenceMode: 'legacy' as const, summaryOnly: false },
  cloudSttProvider: 'unconfigured' as const
}

describe('SpeechSlotControl', () => {
  it('offers one Local or Cloud choice and defaults to Local', () => {
    const html = renderToStaticMarkup(createElement(SpeechSlotControl, { settings: base, patch: () => undefined }))
    expect(html).toContain('aria-label="Transcription source"')
    expect(html).toContain('Local · Parakeet v3')
    expect(html).toContain('Cloud · Nova-3')
    expect(html).toContain('value="local"')
    expect(html).not.toContain('never switches to local')
  })

  it('shows Cloud as the selected value when the broker route is Nova-3', () => {
    const html = renderToStaticMarkup(
      createElement(SpeechSlotControl, {
        settings: {
          ...base,
          brokerSpeech: { transport: 'broker-v1', engine: 'deepgram-nova3' }
        },
        patch: () => undefined
      })
    )
    expect(html).toContain('value="cloud"')
    expect(html).toContain('selected')
  })

  it('hides the choice on a managed cloud-only profile', () => {
    const hidden = renderToStaticMarkup(
      createElement(SpeechSlotControl, {
        settings: {
          ...base,
          enterpriseLive: { managed: true, inferenceMode: 'cloud-only', summaryOnly: false }
        },
        patch: () => undefined
      })
    )
    expect(hidden).toBe('')
  })

  it('disables the choice when the broker is managed and leaves it usable when only the on-device engine is', () => {
    const brokerLocked = renderToStaticMarkup(
      createElement(SpeechSlotControl, {
        settings: { ...base, managedKeys: ['brokerSpeech'] },
        patch: () => undefined
      })
    )
    expect(brokerLocked).toMatch(/<select[^>]*disabled/)
    const engineLocked = renderToStaticMarkup(
      createElement(SpeechSlotControl, {
        settings: { ...base, managedKeys: ['asrEngine'], asrEngine: 'whisper' },
        patch: () => undefined
      })
    )
    expect(engineLocked).not.toMatch(/<select[^>]*disabled/)
    expect(engineLocked).toContain('Local · Whisper')
    // Local is the stored engine itself, so no note calls it a different one.
    expect(engineLocked).not.toContain('A different on-device engine')
  })

  it('does not present another hosted route as the Nova-3 choice', () => {
    const html = renderToStaticMarkup(
      createElement(SpeechSlotControl, {
        settings: {
          ...base,
          brokerSpeech: { transport: 'broker-v1', engine: 'cloudflare-nova3' }
        },
        patch: () => undefined
      })
    )
    expect(html).toContain('Saved hosted route')
    expect(html).toContain('<option value="cloud">Cloud · Nova-3</option>')
    expect(html).toContain('A different hosted route is saved. Choosing Cloud switches it to Nova-3.')
    expect(html).not.toContain('value="local" selected')
    expect(html).not.toContain('value="cloud" selected')
  })

  it('the cloud-only route screen does not promise a Parakeet fallback', () => {
    const text = readModuleSource(__dirname, './CloudSpeechSection').text.replace(/\s+/g, ' ')
    expect(text).toContain('never switches to local inference')
    expect(text).not.toContain('continues on it')
    expect(text).not.toContain('continues on Parakeet')
  })

  it('reflects the active on-device engine in the Local option label', () => {
    const cohere = renderToStaticMarkup(
      createElement(SpeechSlotControl, { settings: { ...base, asrEngine: 'cohere' }, patch: () => undefined })
    )
    expect(cohere).toContain('Local · Cohere Transcribe 2')

    const whisper = renderToStaticMarkup(
      createElement(SpeechSlotControl, { settings: { ...base, asrEngine: 'whisper' }, patch: () => undefined })
    )
    expect(whisper).toContain('Local · Whisper')

    const apple = renderToStaticMarkup(
      createElement(SpeechSlotControl, { settings: { ...base, asrEngine: 'apple' }, patch: () => undefined })
    )
    expect(apple).toContain('Local · Apple Speech')
  })
})

describe('SpeechSlotControl with TinyASR', () => {
  it('names it in the Local option', () => {
    const html = renderToStaticMarkup(
      createElement(SpeechSlotControl, { settings: { ...base, asrEngine: 'tinyasr' }, patch: () => undefined })
    )
    expect(html).toContain('Local · TinyASR')
  })
})
