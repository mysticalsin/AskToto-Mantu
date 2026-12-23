import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { OperatorGateToast } from '../components/OperatorGateToast'
import { createMicOnlyOnce, LISTEN_RIGHTS_MSG, micOnlyRefusal, RIGHTS_START_TTL_MS } from './listen-preflight'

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
    // The session keeps the saved source: cloud speech admits it (main checks the requested tracks against the
    // saved choice), and the failed system side shows that only the microphone is heard.
    once.arm()
    expect(once.startSource('both')).toBe('both')
    expect(once.startSource('system')).toBe('mic')
    expect(once.startSource(undefined)).toBe('both')
    once.spend('both')
    expect(once.startSource('system')).toBe('system')
    once.arm()
    now += RIGHTS_START_TTL_MS + 1
    expect(once.sourceFor(undefined)).toBe('both')
  })
})

describe('"them only" with cloud speech: nothing is asked for a start that could not run', () => {
  const cloud = { transport: 'broker-v1' }

  it('refuses the press and says what to change', () => {
    expect(micOnlyRefusal({ audioSource: 'system', brokerSpeech: cloud })).toContain('"Listen to"')
  })

  it('lets every other choice start', () => {
    expect(micOnlyRefusal({ audioSource: 'both', brokerSpeech: cloud })).toBeNull()
    expect(micOnlyRefusal({ audioSource: 'mic', brokerSpeech: cloud })).toBeNull()
    expect(micOnlyRefusal({ audioSource: 'system' })).toBeNull()
    expect(micOnlyRefusal(null)).toBeNull()
  })
})
