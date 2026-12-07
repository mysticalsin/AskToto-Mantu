import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ActiveSpeechEngine, activeSpeechEngineName } from './ActiveSpeechEngine'
import { readModuleSource } from '../../../../test-helpers/module-source'

describe('Speech tab names the active engine', () => {
  it('is Parakeet by default', () => {
    expect(activeSpeechEngineName(undefined)).toBe('Parakeet')
    expect(renderToStaticMarkup(<ActiveSpeechEngine engine="parakeet" />)).toContain('Speech engine: Parakeet')
  })
  it('names the other engines', () => {
    expect(activeSpeechEngineName('whisper')).toBe('Whisper')
    expect(activeSpeechEngineName('apple')).toBe('Apple Speech')
  })
  it('is drawn at the top of the on-device speech settings', () => {
    const src = readModuleSource(__dirname, './OnDeviceSpeechSettings').text
    expect(src).toMatch(
      /<ActiveSpeechEngine engine=\{settings\.asrEngine\} \/>\s*(?:<SpeechModelCatalog\b[^>]*\/>\s*)?<CoreAsrAssetsRow\b[^>]*\/>/
    )
  })
})
