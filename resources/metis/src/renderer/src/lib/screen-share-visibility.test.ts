import { describe, expect, it, vi } from 'vitest'
import { toggleScreenShareVisibility } from './screen-share-visibility'

type Patched = { contentProtection: boolean }

function deferredPatch(): {
  patch: (p: Patched) => Promise<Patched>
  calls: Patched[]
  resolve: (applied: Patched) => void
  reject: (reason: Error) => void
} {
  // one pending promise per call, settled by the test, so the order of write and confirmation is observable
  const calls: Patched[] = []
  let resolve: (applied: Patched) => void = () => {}
  let reject: (reason: Error) => void = () => {}
  const patch = (p: Patched): Promise<Patched> => {
    calls.push(p)
    return new Promise<Patched>((res, rej) => {
      resolve = res
      reject = rej
    })
  }
  return { patch, calls, resolve: (applied) => resolve(applied), reject: (reason) => reject(reason) }
}

describe('toggleScreenShareVisibility', () => {
  it('hides and confirms only after main has applied the write', async () => {
    const { patch, calls, resolve } = deferredPatch()
    const confirm = vi.fn()
    const done = toggleScreenShareVisibility(false, patch, confirm)
    expect(calls).toEqual([{ contentProtection: true }])
    expect(confirm).not.toHaveBeenCalled()
    resolve({ contentProtection: true })
    await done
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(confirm).toHaveBeenCalledWith('hidden')
  })

  it('shows and confirms visible only after the write resolved', async () => {
    const { patch, calls, resolve } = deferredPatch()
    const confirm = vi.fn()
    const done = toggleScreenShareVisibility(true, patch, confirm)
    expect(calls).toEqual([{ contentProtection: false }])
    expect(confirm).not.toHaveBeenCalled()
    resolve({ contentProtection: false })
    await done
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(confirm).toHaveBeenCalledWith('visible')
  })

  it('does not confirm a write main did not apply', async () => {
    const { patch, resolve } = deferredPatch()
    const confirm = vi.fn()
    const done = toggleScreenShareVisibility(true, patch, confirm)
    resolve({ contentProtection: true })
    await done
    expect(confirm).not.toHaveBeenCalled()
  })

  it('does not confirm a write that failed', async () => {
    const { patch, reject } = deferredPatch()
    const confirm = vi.fn()
    const done = toggleScreenShareVisibility(false, patch, confirm)
    reject(new Error('settings folder is read only'))
    await expect(done).rejects.toThrow('settings folder is read only')
    expect(confirm).not.toHaveBeenCalled()
  })
})
