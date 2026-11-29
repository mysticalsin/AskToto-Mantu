import { expect, it } from 'vitest'
import { agreedBeforeSend, between, read } from '../../test-helpers/meeting-send-agree-gate'

it('follow-up', () => {
  const body = between(
    read('src/renderer/src/App.tsx'),
    'const generateFollowup = useCallback(async () => {',
    'const generateBookMeetings = useCallback(() => {'
  )
  expect(body.includes('followup.run(')).toBe(true)
  expect(body.includes("providerOverride: 'dust'")).toBe(true)
  expect(agreedBeforeSend(body, 'followup.run(')).toBe(true)
})
