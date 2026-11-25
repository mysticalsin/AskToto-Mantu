import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../../test-helpers/module-source'
import { DictationHistory, MyWords, PasteInApps } from './DictationLibrary'
import { LIBRARY_COPY } from './dictation-library-model'

describe('Dictation library surfaces', () => {
  it('My words starts with an add box and no invented content', () => {
    const html = renderToStaticMarkup(<MyWords disabled={false} />)
    expect(html).toContain(LIBRARY_COPY.wordsTitle)
    expect(html).toContain(LIBRARY_COPY.wordPlaceholder)
    expect(html).toContain('data-dictation-words')
  })

  it('History explains the opt-in when remembering is off', () => {
    const off = renderToStaticMarkup(<DictationHistory remember={false} refreshKey="" disabled={false} />)
    expect(off).toContain('data-dictation-history')
    expect(off).toContain(LIBRARY_COPY.historyTitle)
  })

  it('the paste list shows what is stored, empty by default, and says the never-paste choice wins', () => {
    const empty = renderToStaticMarkup(
      <PasteInApps apps={[]} disabled={false} neverPaste={false} onCommit={() => undefined} />
    )
    expect(empty).toContain('value=""')
    expect(empty).not.toContain(LIBRARY_COPY.pasteNeverNote)
    const set = renderToStaticMarkup(
      <PasteInApps apps={['Word', 'Terminal']} disabled={false} neverPaste onCommit={() => undefined} />
    )
    expect(set).toContain('value="Word, Terminal"')
    expect(set).toContain(LIBRARY_COPY.pasteNeverNote.replace(/"/g, '&quot;'))
  })

  it('the Dictation section draws all three, and the paste list only where the adapter can paste (macOS)', () => {
    const src = readModuleSource(__dirname, './DictationSection').text
    expect(src).toContain('<MyWords')
    expect(src).toContain('<DictationHistory')
    expect(src).toMatch(/\{!windows && \(\s*<PasteInApps/)
  })

  it('reads only the bridges main validated, and never writes a history entry from the renderer', () => {
    const src = readModuleSource(__dirname, './DictationLibrary').text
    expect(src).not.toMatch(/appendHistory|addHistory|writeHistory/)
    expect(src).toContain('totoMembers().dictationLibrary')
    expect(src).toContain('totoMembers().dictationMemory')
  })
})
