import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('nullable show listener', () => {
  it('is called with a normal call, because onShow?.() is TS2349 (Type never)', () => {
    const src = readFileSync(new URL('./overlay-workspace-pinning.test.ts', import.meta.url), 'utf8')
    expect(src).not.toContain('onShow?.()')
  })
})
