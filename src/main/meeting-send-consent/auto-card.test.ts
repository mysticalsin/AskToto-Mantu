import { expect, it } from 'vitest'
import { agreedBeforeSend, between, read } from '../../test-helpers/meeting-send-agree-gate'

it('auto-card', () => {
  const body = between(
    read('src/renderer/src/App.tsx'),
    'const honkedRef = useRef(false)',
    'const openSettings = useCallback'
  )
  expect(body.includes('suggest.run(noDecisionAsk())')).toBe(true)
  expect(agreedBeforeSend(body, 'suggest.run(noDecisionAsk())')).toBe(true)
})
