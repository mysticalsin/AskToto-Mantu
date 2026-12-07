import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountComponent, textOf } from '../../test-helpers/hook-runtime'
import { OpenClaudeFolderButton } from './OpenClaudeFolderButton'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const open = vi.fn()
beforeEach(() => {
  open.mockReset()
  vi.stubGlobal('window', { toto: { openBrainForClaude: open } })
})
afterEach(() => vi.unstubAllGlobals())

async function press(): Promise<ReturnType<typeof mountComponent>> {
  const m = mountComponent(OpenClaudeFolderButton, {})
  m.one((e) => e.type === 'button', 'button').props.onClick()
  await m.settle()
  return m
}

describe('OpenClaudeFolderButton', () => {
  it('says why when the folder does not exist yet', async () => {
    open.mockResolvedValue({ ok: false, path: '/x/wiki' })
    expect(textOf((await press()).tree())).toMatch(/not ready/i)
  })
  it('says so when signed out', async () => {
    open.mockResolvedValue({ ok: false, path: '' })
    expect(textOf((await press()).tree())).toMatch(/sign in/i)
  })
  it('says so when the call rejects', async () => {
    open.mockRejectedValue(new Error('x'))
    expect(textOf((await press()).tree())).toMatch(/try again/i)
  })
  it('is quiet when the folder opens', async () => {
    open.mockResolvedValue({ ok: true, path: '/x/wiki' })
    expect(textOf((await press()).tree())).not.toMatch(/not ready|sign in|try again/i)
  })
})
