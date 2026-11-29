import { expect, it } from 'vitest'
import { agreedBeforeSend, between, read } from '../../test-helpers/meeting-send-agree-gate'

it('live-recap', () => {
  const body = between(
    read('src/renderer/src/App.tsx'),
    'const maybeFireRecap = useCallback(() => {',
    'const endReview = useCallback(() => {'
  )
  expect(body.includes('transcript: tx')).toBe(true)
  expect(body.includes("providerOverride: 'dust'")).toBe(true)
  expect(agreedBeforeSend(body, 'ask.run(')).toBe(true)
})
