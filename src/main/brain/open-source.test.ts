import { describe, expect, it, vi } from 'vitest'
import { openSource, UNAVAILABLE, WHILE_RECORDING, type OpenSourceDeps } from './open-source'

const FILE = '2026-12-10_140000-contoso.md'

function deps(over: Partial<OpenSourceDeps> = {}) {
  const deliver = vi.fn(() => true)
  return {
    deliver,
    all: {
      ingested: () => ({ [FILE]: { ok: true }, 'team/sam/x.md': { ok: true }, 'failed.md': { ok: false } }),
      confidential: async () => new Set<string>(),
      onDisk: async () => true,
      recording: () => false,
      deliver,
      ...over
    } satisfies OpenSourceDeps
  }
}

describe('openSource', () => {
  it('delivers a meeting this account has read, with the passage', async () => {
    const d = deps()
    expect(await openSource({ file: FILE, passage: 'by Friday' }, d.all)).toEqual({ ok: true })
    expect(d.deliver).toHaveBeenCalledWith({ file: FILE, passage: 'by Friday' })
  })

  it.each([
    ['a path', { file: `../${FILE}` }],
    ['a meeting of another account (not in this index)', { file: '2026-12-11_090000-fabrikam.md' }],
    ['a teammate file', { file: 'team/sam/x.md' }],
    ['a meeting that was never read', { file: 'failed.md' }],
    ['no file', {}],
    ['not an object', 'x.md']
  ])('refuses %s without naming it', async (_name, raw) => {
    const d = deps()
    expect(await openSource(raw, d.all)).toEqual({ ok: false, error: UNAVAILABLE })
    expect(d.deliver).not.toHaveBeenCalled()
  })

  it('refuses a confidential meeting, a deleted one, and when confidentiality cannot be read', async () => {
    for (const over of [
      { confidential: async () => new Set([FILE]) },
      { onDisk: async () => false },
      { confidential: async () => Promise.reject(new Error('unreadable')) }
    ]) {
      const d = deps(over)
      expect(await openSource({ file: FILE }, d.all)).toEqual({ ok: false, error: UNAVAILABLE })
      expect(d.deliver).not.toHaveBeenCalled()
    }
  })

  it('never leaves a meeting that is being recorded', async () => {
    const d = deps({ recording: () => true })
    expect(await openSource({ file: FILE }, d.all)).toEqual({ ok: false, error: WHILE_RECORDING })
    expect(d.deliver).not.toHaveBeenCalled()
  })
})
