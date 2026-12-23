/// <reference types="vite/client" />
/** The accent fill colour is too dark to be read as text on the dark surfaces (about 2.4:1; AA needs 4.5:1).
 *  Text and icons take --color-accent-text. See docs/design/accent-text-contrast.md. */
import { describe, expect, it } from 'vitest'

const sources = import.meta.glob('./**/*.tsx', { query: '?raw', import: 'default', eager: true }) as Record<
  string,
  string
>
const FILL_AS_TEXT = /(?<![\w-])text-(?:\[(?:color:)?var\(--(?:cl-primary|color-accent)\)\]|accent(?![\w-]))/

describe('accent colour as text', () => {
  it('no component colours text or an icon with the fill accent', () => {
    const components = Object.entries(sources).filter(([file]) => !file.includes('.test.'))
    expect(components.length).toBeGreaterThan(50)
    expect(components.filter(([, code]) => FILL_AS_TEXT.test(code)).map(([file]) => file)).toEqual([])
  })

  it('the line count beside Show Transcript is not faded below AA', () => {
    const transcript = sources['./components/review/ReviewTranscript.tsx'] ?? ''
    expect(transcript).toContain('lines</span>')
    expect(transcript).not.toContain('opacity-60">·')
  })
})
