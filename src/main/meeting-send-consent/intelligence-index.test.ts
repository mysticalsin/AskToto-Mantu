import { expect, it } from 'vitest'
import { agreedBeforeSend, between, read } from '../../test-helpers/meeting-send-agree-gate'

it('intelligence-index', () => {
  const body = between(
    read('src/main/brain/intelligence-work.ts'),
    'async function recapMissingMeetings(',
    'export function startIntelligenceWork('
  )
  expect(body.includes('deps.generate(meeting)')).toBe(true)
  expect(agreedBeforeSend(body, 'deps.generate(meeting)')).toBe(true)
})
