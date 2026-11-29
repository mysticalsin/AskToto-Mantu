import { expect, it } from 'vitest'
import { agreedBeforeSend, between, read } from '../../test-helpers/meeting-send-agree-gate'

it('next-steps', () => {
  const body = between(
    read('src/renderer/src/components/Review.tsx'),
    'const runNextStepPushes = async (): Promise<void> => {',
    'const copyFollowup = (): void => {'
  )
  expect(body.includes('window.toto.mcpPush(')).toBe(true)
  expect(agreedBeforeSend(body, 'window.toto.mcpPush(')).toBe(true)
})
