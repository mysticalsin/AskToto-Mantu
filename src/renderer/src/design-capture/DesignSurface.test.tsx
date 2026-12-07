import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DesignSurface } from './DesignSurface'
import { DESIGN_STATES } from './states'

describe('design state error-recoverable (P5)', () => {
  const state = DESIGN_STATES.find((s) => s.id === 'error-recoverable')
  const html = state ? renderToStaticMarkup(<DesignSurface state={state} />) : ''

  it('is one plain sentence and one action, with no heading and no Copy', () => {
    expect(html).toContain('role="alert"')
    expect(html).not.toMatch(/<strong|<h\d|Something went wrong|Copy/)
    expect(html.match(/<button/g)?.length).toBe(1)
    const sentence = html
      .replace(/<button[\s\S]*?<\/button>/, '')
      .replace(/<[^>]+>/g, '')
      .trim()
    expect(sentence.split(/(?<=[.!?])\s+/)).toHaveLength(1)
  })
})
