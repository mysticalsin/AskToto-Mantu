import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MODIFIER_BITS as B } from '@shared/voice/modifier-mask'
import type { LineHelperHandlers, LineHelperSpec } from '../infra/process/line-helper-host'

const hoisted = vi.hoisted(() => {
  const spawned: Array<{ spec: LineHelperSpec; handlers: LineHelperHandlers; killed: boolean }> = []
  return {
    spawned,
    spawnLineHelper: vi.fn((spec: LineHelperSpec, handlers: LineHelperHandlers) => {
      const entry = { spec, handlers, killed: false }
      spawned.push(entry)
      return {
        kill: () => {
          entry.killed = true
        }
      }
    }),
    winHelperSpec: vi.fn((job: string, args?: string[]) => ({
      command: 'metis-win-helper.exe',
      args: [job, ...(args ?? [])]
    })),
    refuseWinHelper: vi.fn()
  }
})

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/tmp', isAccessibilitySupportEnabled: () => false },
  powerMonitor: { on: vi.fn() }
}))
vi.mock('../logger', () => ({ mainLog: { info: vi.fn(), warn: vi.fn() }, auditLog: vi.fn() }))
vi.mock('../infra/process/line-helper-host', () => ({ spawnLineHelper: hoisted.spawnLineHelper }))
vi.mock('../infra/process/win-helper', () => ({
  winHelperSpec: hoisted.winHelperSpec,
  refuseWinHelper: hoisted.refuseWinHelper,
  WIN_HELPER_ANSWER_MS: 10_000
}))

import { createVoiceChordWiring } from './chord-wiring'

describe('shared watch-modifiers helper across voice and dictation wirings', () => {
  beforeEach(() => {
    hoisted.spawned.length = 0
    hoisted.spawnLineHelper.mockClear()
    hoisted.refuseWinHelper.mockClear()
  })

  it('spawns one shared helper for two wirings and keeps it alive until both stop', async () => {
    const firstPending: string[] = []
    const secondPending: string[] = []
    const power = { on: vi.fn() }
    const make = (chordMask: number, onPending: (phase: 'start' | 'cancel') => void) =>
      createVoiceChordWiring({
        platform: 'win32',
        enabled: () => true,
        requireAuth: () => true,
        meetingReserved: () => false,
        onboardingExclusive: () => false,
        isAccessibilitySupportEnabled: () => false,
        power,
        chordMask: () => chordMask,
        onPending,
        audit: () => undefined,
        log: () => undefined
      })

    const voice = make(B.rightControl, (p) => firstPending.push(p))
    const dictation = make(B.rightAlt, (p) => secondPending.push(p))

    voice.start()
    dictation.start()

    // One shared watch-modifiers process instead of two identical 25 Hz pollers.
    expect(hoisted.spawned).toHaveLength(1)

    hoisted.spawned[0]!.handlers.onLine('m 0 0')
    hoisted.spawned[0]!.handlers.onLine(`m ${B.rightControl} 0`)
    expect(firstPending).toEqual(['start'])
    expect(secondPending).toEqual([])

    hoisted.spawned[0]!.handlers.onLine(`m ${B.rightAlt} 0`)
    expect(secondPending).toEqual(['start'])

    voice.stop()
    expect(hoisted.spawned[0]!.killed).toBe(false)

    dictation.stop()
    expect(hoisted.spawned[0]!.killed).toBe(true)
  })
})
