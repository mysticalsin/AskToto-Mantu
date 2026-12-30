import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ShowOnDisplay } from './ShowOnDisplay'

describe('Show Métis on', () => {
  it('names the default choice by the mouse, and says that Métis follows it', () => {
    const html = renderToStaticMarkup(<ShowOnDisplay value={null} locked={false} onChange={() => undefined} />)
    expect(html).toContain('>Whichever screen my mouse is on</option>')
    expect(html).toContain('Métis follows your mouse from one screen to another. Pick a screen to keep it there.')
  })

  it('does not ask for a screen when the organisation has locked the choice', () => {
    const html = renderToStaticMarkup(<ShowOnDisplay value={null} locked onChange={() => undefined} />)
    expect(html).toContain('Métis follows your mouse from one screen to another.')
    expect(html).not.toContain('Pick a screen to keep it there')
  })
})
