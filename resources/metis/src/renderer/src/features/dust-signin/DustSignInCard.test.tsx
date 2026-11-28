import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DustSignInView } from './DustSignInCard'

describe('Dust sign-in waiting step', () => {
  it('shows the page address when the browser may not have opened it', () => {
    const html = renderToStaticMarkup(
      createElement(DustSignInView, {
        state: { phase: 'waiting', userCode: 'ABCD-EFGH', verificationUri: 'https://signin.example/device' },
        flow: { start: () => undefined, choose: () => undefined, cancel: () => undefined },
        reason: 'Sign in once to continue.'
      })
    )
    expect(html).toContain('If the browser did not open the page, copy this address:')
    expect(html).toContain('https://signin.example/device')
    expect(html).toContain('ABCD-EFGH')
  })
})
