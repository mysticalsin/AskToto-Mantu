import { expect, it } from 'vitest'
import { agreedBeforeSend, between, read } from '../../test-helpers/meeting-send-agree-gate'

it('brain-ingest', () => {
  const body = between(
    read('src/main/index.ts'),
    "if (!completed.has('ingest'))",
    "if (!completed.has('speaker-save'))"
  )
  expect(body.includes('enqueueIngest(')).toBe(true)
  expect(agreedBeforeSend(body, 'enqueueIngest(')).toBe(true)
})
