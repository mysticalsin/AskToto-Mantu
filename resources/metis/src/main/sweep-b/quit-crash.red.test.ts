/**
 * Sweep B red tests. Quit and crash paths flush within 2000 ms, and a failed save is not a clean quit.
 */
import { describe, expect, it, vi } from 'vitest'
import { QUIT_DRAIN_CAP_MS, runQuitFlush } from '../../renderer/src/lib/quit-flush'
import { QUIT_DEADLINE_MS, QUIT_FLUSH_CEILING_MS } from '../lifecycle/app-quit-lifecycle'
import { installExitPaths } from '../lifecycle/exit-paths'

describe('quit flush stays inside the ceiling', () => {
  it('caps the live drain so the save still fits under 2000 ms', () => {
    expect(QUIT_FLUSH_CEILING_MS).toBe(2_000)
    expect(QUIT_DEADLINE_MS).toBe(3_000)
    expect(QUIT_DRAIN_CAP_MS).toBeLessThan(QUIT_FLUSH_CEILING_MS)
  })

  it('does not acknowledge a quit flush that failed with ENOSPC or EACCES', async () => {
    for (const code of ['ENOSPC', 'EACCES'] as const) {
      const ack = vi.fn()
      await runQuitFlush(async () => {
        throw Object.assign(new Error(code), { code })
      }, ack)
      expect(ack).not.toHaveBeenCalled()
    }
  })

  it('flushes a live meeting before a fatal relaunch exits', () => {
    const order: string[] = []
    const app = {
      on: (): void => undefined,
      quit: (): void => {
        order.push('quit')
      },
      relaunch: (): void => {
        order.push('relaunch')
      },
      exit: (): void => {
        order.push('exit')
      }
    }
    const paths = installExitPaths(app, {
      stopAll: () => undefined,
      closeBootWatch: () => undefined,
      warn: () => undefined
    })
    paths.exitAndRelaunch()
    expect(order[0]).toBe('quit')
    expect(order).not.toContain('exit')
  })
})
