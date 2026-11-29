import { expect, it } from 'vitest'
import { agreedBeforeSend, between, read } from '../../test-helpers/meeting-send-agree-gate'

it('book-meetings', () => {
  const body = between(
    read('src/renderer/src/App.tsx'),
    'const generateBookMeetings = useCallback(() => {',
    'const capture = useCallback(async () => {'
  )
  expect(body.includes('booking.run(')).toBe(true)
  expect(agreedBeforeSend(body, 'booking.run(')).toBe(true)
})
