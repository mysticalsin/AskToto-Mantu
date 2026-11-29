import { expect, it } from 'vitest'
import { agreedBeforeSend, between, read } from '../../test-helpers/meeting-send-agree-gate'

it('cold-call-coaching', () => {
  const body = between(
    read('src/renderer/src/App.tsx'),
    'const generateColdCallCoaching = useCallback(() => {',
    'const maybeFireRecap = useCallback(() => {'
  )
  expect(body.includes('coaching.run(')).toBe(true)
  expect(agreedBeforeSend(body, 'coaching.run(')).toBe(true)
})
