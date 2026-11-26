import { describe, expect, it } from 'vitest'
import { restoreSharedInstall } from './checks.mjs'

describe('restoreSharedInstall', () => {
  const app = 'D:\\a\\_temp\\smoke\\Metis.exe'

  it('does nothing when the shared install survived the second Setup', () => {
    const calls: string[] = []
    const out = restoreSharedInstall('S.exe', app, {
      exists: () => true,
      install: (...args: unknown[]) => void calls.push(String(args))
    } as never)
    expect(out).toEqual({ presentAfterDefenderInstall: true, restored: false })
    expect(calls).toEqual([])
  })

  it('reinstalls the same Setup into the shared install directory when the second Setup removed it', () => {
    let present = false
    const installs: unknown[][] = []
    const out = restoreSharedInstall('S.exe', app, {
      exists: () => present,
      install: (...args: unknown[]) => {
        installs.push(args)
        present = true
        return 0
      }
    } as never)
    expect(installs).toEqual([['S.exe', 'D:\\a\\_temp\\smoke']])
    expect(out).toEqual({ presentAfterDefenderInstall: false, restored: true, installExit: 0 })
  })

  it('reports a restore that did not bring the app back', () => {
    const out = restoreSharedInstall('S.exe', app, { exists: () => false, install: () => 1 } as never)
    expect(out).toEqual({ presentAfterDefenderInstall: false, restored: false, installExit: 1 })
  })

  it('has nothing to restore without ACC_APP', () => {
    expect(restoreSharedInstall('S.exe', undefined)).toEqual({ restored: false, reason: 'ACC_APP not set' })
  })
})
