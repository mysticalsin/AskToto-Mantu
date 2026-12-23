import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { OperatorGateToast } from '../components/OperatorGateToast'
import { createMicOnlyOnce, LISTEN_RIGHTS_MSG, RIGHTS_START_TTL_MS } from './listen-preflight'

describe('Meeting audio off: one press starts with the microphone alone', () => {
  it('the rights message offers it', () => {
    const html = renderToStaticMarkup(
      createElement(OperatorGateToast, { message: LISTEN_RIGHTS_MSG, onDismiss: () => undefined })
    )
    expect(html).toContain('Use microphone only')
    // Main refuses a start that no trusted click on a meeting-start control preceded.
    expect(html).toMatch(/<button[^>]*data-metis-meeting-start[^>]*>Use microphone only</)
  })

  it('applies to one start and never changes the saved choice', () => {
    let now = 1_000
    const once = createMicOnlyOnce(() => now)
    expect(once.sourceFor('both')).toBe('both')
    once.arm()
    expect(once.sourceFor('both')).toBe('mic')
    expect(once.spend('mic')).toBe('mic')
    expect(once.sourceFor('both')).toBe('both')
    once.arm()
    now += RIGHTS_START_TTL_MS + 1
    expect(once.sourceFor(undefined)).toBe('both')
  })
})
