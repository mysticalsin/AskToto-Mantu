import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { ActiveSpeechEngine, activeSpeechEngineName, runningSpeechEngine } from './ActiveSpeechEngine'
import { readModuleSource } from '../../../../test-helpers/module-source'

describe('Speech tab names the active engine', () => {
  it('is Parakeet by default', () => {
    expect(activeSpeechEngineName(undefined)).toBe('Parakeet')
    expect(renderToStaticMarkup(<ActiveSpeechEngine settings={{ asrEngine: 'parakeet' }} />)).toContain(
      'Speech engine: Parakeet'
    )
  })
  it('names the other engines', () => {
    expect(activeSpeechEngineName('whisper')).toBe('Whisper')
    expect(activeSpeechEngineName('apple')).toBe('Apple Speech')
  })
  it('names TinyASR, and Whisper for a language it does not know', async () => {
    expect(activeSpeechEngineName('tinyasr')).toBe('TinyASR')
    expect(await runningSpeechEngine({ asrEngine: 'tinyasr', asrLanguage: 'French' })).toBe('tinyasr')
    expect(await runningSpeechEngine({ asrEngine: 'tinyasr', asrLanguage: 'Welsh' })).toBe('whisper')
  })
  it('names Whisper where the TinyASR component cannot run, with its files still here', async () => {
    const card = { id: 'tinyasr-v1', state: 'ready', problem: 'component' }
    vi.stubGlobal('window', { toto: { speechModels: async () => ({ cards: [card] }) } })
    expect(await runningSpeechEngine({ asrEngine: 'tinyasr' })).toBe('whisper')
    vi.unstubAllGlobals()
  })
  it('names what a meeting would run, not only what is selected', async () => {
    const cloud = { transport: 'broker-v1', engine: 'deepgram-nova3' } as const
    expect(await runningSpeechEngine({ asrEngine: 'parakeet', brokerSpeech: cloud })).toBe('cloud')
    expect(await runningSpeechEngine({ asrEngine: 'parakeet', asrLanguage: 'Japanese' })).toBe('whisper')
    expect(activeSpeechEngineName('cloud')).toBe('Cloud · Nova-3')
  })
  it('is drawn at the top of the on-device speech settings', () => {
    const src = readModuleSource(__dirname, './OnDeviceSpeechSettings').text
    expect(src).toMatch(
      /<ActiveSpeechEngine settings=\{settings\} \/>\s*(?:<SpeechModelCatalog\b[^>]*\/>\s*)?<CoreAsrAssetsRow\b[^>]*\/>/
    )
  })
})
