import { describe, expect, it } from 'vitest'
import { RENDERER_JS_BUDGET_BYTES, rendererBudgetError } from './check-renderer-bytes.mjs'

describe('renderer JS budget', () => {
  it('uses the Gauge budget of 5207419 bytes', () => {
    expect(RENDERER_JS_BUDGET_BYTES).toBe(5207419)
  })

  it('fails when the production bundle is over the budget', () => {
    expect(rendererBudgetError(5_254_691)).toBe('renderer JS is 5254691 bytes, budget is 5207419 bytes')
  })

  it('passes when the production bundle is within the budget', () => {
    expect(rendererBudgetError(5_207_419)).toBeNull()
    expect(rendererBudgetError(5_200_155)).toBeNull()
  })
})
