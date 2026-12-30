import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { SpeechModelCard } from '@shared/speech-model-cards'
import { SpeechModelCardList } from './SpeechModelCards'

const card = (over: Partial<SpeechModelCard>): SpeechModelCard => ({
  id: 'whisper-base',
  label: 'Whisper Base',
  downloadBytes: 161_000_000,
  languages: 'all',
  state: 'not-downloaded',
  progress: 0,
  picked: false,
  ...over
})

const render = (over: Partial<SpeechModelCard>): string =>
  renderToStaticMarkup(<SpeechModelCardList cards={[card(over)]} onAction={() => {}} />)

describe('the speech model cards', () => {
  it('offers the download with its size, and says which model was picked', () => {
    const html = render({ picked: true })
    expect(html).toContain('Download')
    expect(html).toContain('161 MB')
    expect(html).toContain('Picked for this computer')
  })

  it.each([
    [{ state: 'downloading', progress: 0.42 }, ['Downloading, 42 %', 'Cancel']],
    [{ state: 'ready' }, ['Ready to use', 'Use', 'Remove']],
    [{ state: 'in-use' }, ['In use', 'Remove']],
    [{ state: 'selected' }, ['Selected', 'Remove']],
    [{ state: 'failed', error: 'HTTP 404' }, ['Download failed: HTTP 404', 'Try again']],
    [{ problem: 'slow' }, ['Too slow here for live meetings']],
    [{ state: 'blocked' }, ['Your organization manages this']]
  ] as const)('shows %j', (over, texts) => {
    for (const text of texts) expect(render(over)).toContain(text)
  })
})

describe('a model with a long list of languages', () => {
  it('gives the count instead of seventy codes', () => {
    const many = Array.from({ length: 73 }, (_, i) => `x${i}`)
    expect(render({ id: 'tinyasr-v1', label: 'TinyASR', languages: many })).toContain('73 languages')
    expect(render({ languages: ['en', 'fr'] })).toContain('EN, FR')
  })
})

describe('a model that cannot run on this computer', () => {
  it('offers no download and names Whisper only for the chosen engine', () => {
    const other = render({ id: 'tinyasr-v1', problem: 'component' })
    expect(other).toContain('Cannot run on this computer.')
    expect(other).not.toContain('Whisper does the meetings.')
    expect(other).not.toContain('Download</')
    const chosen = render({ id: 'tinyasr-v1', problem: 'component', state: 'ready', whisperStandsIn: true })
    expect(chosen).toContain('Whisper does the meetings.')
    expect(chosen).toContain('Remove')
    expect(chosen).not.toContain('>Use<')
  })
})
