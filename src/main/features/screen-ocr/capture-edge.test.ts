import { describe, expect, it, vi } from 'vitest'

// An edge no tier ships with, so the assertion can only pass when the host reads the budget.
vi.mock('../../../shared/device-budget', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../shared/device-budget')>()
  return {
    ...actual,
    adaptiveDeviceBudget: (cores: number, ram: number) => ({
      ...actual.adaptiveDeviceBudget(cores, ram),
      ocrInteractiveEdge: 1600
    })
  }
})
vi.mock('electron', () => ({ app: {}, nativeImage: {}, powerMonitor: {} }))
vi.mock('../../mac-helper', () => ({ extractScreenLines: vi.fn(), macHelperPresent: () => false }))
vi.mock('../../logger', () => ({ mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { OCR_MAX_EDGE } from './host'

describe('OCR capture edge', () => {
  it("is this machine's budget edge", () => {
    expect(OCR_MAX_EDGE).toBe(1600)
  })
})
