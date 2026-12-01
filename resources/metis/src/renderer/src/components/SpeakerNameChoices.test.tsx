import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { SpeakerNameChoices } from './SpeakerNameChoices'

describe('speaker name choices', () => {
  it('names each button and does not animate', () => {
    const html = renderToStaticMarkup(
      <SpeakerNameChoices labels={['Speaker 1', 'Nia Quill', 'Orin Pell']} current="Speaker 1" />
    )
    expect(html).toContain('aria-label="Name this voice Nia Quill"')
    expect(html).toContain('type="button"')
    expect(html).not.toContain('animate')
    expect(html).not.toContain('transition')
    expect(renderToStaticMarkup(<SpeakerNameChoices labels={['Speaker A']} current="Speaker A" />)).toBe('')
  })
})
