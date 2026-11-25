import { describe, expect, it } from 'vitest'
import { FAINT_AUDIO_RMS, isFaintAudioHallucination } from './faint-transcript-filter'

const faint = FAINT_AUDIO_RMS / 2
const normal = FAINT_AUDIO_RMS * 10

describe('isFaintAudioHallucination', () => {
  it.each(['Thank you.', 'Thanks for watching!', 'Subtitles by the community', 'thanks for watching'])(
    'drops stock phrase %j on faint audio',
    (text) => {
      expect(isFaintAudioHallucination(text, faint)).toBe(true)
    }
  )

  it('keeps the same phrases when the audio was not faint', () => {
    expect(isFaintAudioHallucination('Thank you.', normal)).toBe(false)
    expect(isFaintAudioHallucination('Subtitles by the community', normal)).toBe(false)
  })

  it('keeps real sentences on faint audio', () => {
    expect(isFaintAudioHallucination('Thank you for the update on the budget.', faint)).toBe(false)
  })

  it('drops a line that only repeats the vocabulary text, only on faint audio', () => {
    const vocabulary = ['Métis', 'Parakeet', 'Azure']
    expect(isFaintAudioHallucination('Metis, Parakeet, Azure.', faint, vocabulary)).toBe(true)
    expect(isFaintAudioHallucination('Metis, Parakeet, Azure.', normal, vocabulary)).toBe(false)
    expect(isFaintAudioHallucination('Metis runs on Azure', faint, vocabulary)).toBe(false)
  })

  it.each([
    'Merci beaucoup.',
    'Sous-titres réalisés par la communauté',
    'Obrigado por assistir!',
    'Legendas pela comunidade Amara.org',
    'Gracias por ver el video.',
    'Subtítulos realizados por la comunidad'
  ])('drops multilingual stock hallucination %j only on faint audio', (text) => {
    expect(isFaintAudioHallucination(text, faint)).toBe(true)
    expect(isFaintAudioHallucination(text, normal)).toBe(false)
  })
})
