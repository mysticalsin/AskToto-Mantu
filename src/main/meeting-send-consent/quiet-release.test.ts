import { expect, it } from 'vitest'
import { agreedBeforeSend, between, read } from '../../test-helpers/meeting-send-agree-gate'

it('quiet-release', () => {
  const body = between(
    read('src/renderer/src/lib/quiet-release.ts'),
    'export function quietReleaseAsk(',
    'export function useQuietRelease('
  )
  expect(body.includes('return noDecisionAsk()')).toBe(true)
  expect(agreedBeforeSend(body, 'return noDecisionAsk()')).toBe(true)
})
