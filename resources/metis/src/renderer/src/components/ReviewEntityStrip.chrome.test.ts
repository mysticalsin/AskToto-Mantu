/**
 * Review name chips (METIS-SIMPLE-08). The meeting row and the rename field keep their names
 * for assistive tech, and those names are not printed as lines.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ReviewEntityStrip } from './ReviewEntityStrip'

describe('Review name chips', () => {
  it('names the row and the rename field, hides those lines, and still renders the strip', () => {
    const markup = readFileSync(join(__dirname, 'ReviewEntityStrip.tsx'), 'utf8')
    const row = markup.match(/<div\b[^>]*className="flex items-center gap-2"[^>]*>/)?.[0] ?? ''
    const field = markup.match(/<input\b[^>]*>/)?.[0] ?? ''

    const rendered = renderToStaticMarkup(createElement(ReviewEntityStrip, { file: 'synthetic-meeting.txt' }))
    expect(typeof rendered).toBe('string')
    expect(markup).toContain('{c.name}')
    expect(markup).not.toMatch(/>\s*In this meeting\s*</)
    expect(markup).not.toMatch(/>\s*Correct name\s*</)
    expect(row).toContain('aria-label="In this meeting"')
    expect(field).toContain('aria-label="Correct name"')
  })
})
