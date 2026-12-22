import { describe, expect, it } from 'vitest'
import { UpdateRecapPayloadSchema } from './ipc'

describe('recap length limit', () => {
  it('accepts a summary as long as the model can write', () => {
    const recap = 'a'.repeat(45_000)
    const parsed = UpdateRecapPayloadSchema.safeParse({
      file: '2026-01-01_100000-sync.md',
      recap,
      recapStatus: 'complete'
    })
    expect(parsed.success).toBe(true)
  })
})
