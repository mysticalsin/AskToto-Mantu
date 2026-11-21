/** T16 round 2: the long-running erasers stop acting once the pinned partition is no longer in force. */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createProductionErasers, type ErasureHost } from './erasers'

const roots: string[] = []
afterEach(() => {
  while (roots.length) rmSync(roots.pop() as string, { recursive: true, force: true })
})

const PID = 'a1'.repeat(12)
const ROOT_A = `.brain-p-${'a'.repeat(24)}`
const ROOT_B = `.brain-p-${'b'.repeat(24)}`

function dir(): string {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'synthetic-owner-pinned-')))
  roots.push(path)
  return path
}

function hostFor(extra: Partial<ErasureHost>): ErasureHost {
  const noop = (): never => {
    throw new Error('not called')
  }
  return {
    userData: noop,
    partitionId: () => PID,
    meetingsFolder: noop,
    brainRoot: noop,
    deleteMeetings: noop,
    meetingCount: noop,
    purgeBrain: noop,
    removeWiki: noop,
    purgeGraph: noop,
    clearArtifacts: noop,
    clearHistoryCache: noop,
    clearTaskBrowserProfile: noop,
    purgeOperatorQueue: noop,
    clearMainLog: async () => undefined,
    clearRendererStorage: async () => undefined,
    runCredentialCleanup: noop,
    ...extra
  } as ErasureHost
}

describe('erasers pinned to the owner who confirmed the erasure', () => {
  it('the participant-notes eraser never asks the Operator once no partition is in force', async () => {
    const meetings = dir()
    mkdirSync(join(meetings, 'Inbox'), { recursive: true })
    const note = join(meetings, 'Inbox', `participant-notes-${'a'.repeat(32)}.md`)
    writeFileSync(note, 'synthetic')
    const remote = vi.fn(async () => 'erased' as const)
    const host = hostFor({ partitionId: () => null, meetingsFolder: () => meetings, eraseOperatorMeetingData: remote })
    expect(await createProductionErasers(host)['participant-notes']!.erase()).toEqual({ outcome: 'failed', count: 1 })
    expect(remote).not.toHaveBeenCalled()
    expect(existsSync(note)).toBe(false)
  })

  it('the meetings eraser hands the owner check down and it turns false once no partition is in force', async () => {
    let pid: string | null = PID
    const seen: Array<boolean | null> = []
    const host = hostFor({
      partitionId: () => pid,
      deleteMeetings: async (ownerCurrent?: () => boolean) => {
        seen.push(ownerCurrent?.() ?? null)
        pid = null
        seen.push(ownerCurrent?.() ?? null)
        return { ok: true, deleted: 0, failed: 0 }
      }
    })
    await createProductionErasers(host).meetings!.erase()
    expect(seen).toEqual([true, false])
  })

  it('the brain eraser judges what is left by the root it started with', async () => {
    const meet = dir()
    for (const root of [ROOT_A, ROOT_B]) {
      mkdirSync(join(meet, root), { recursive: true })
      writeFileSync(join(meet, root, 'x'), 'synthetic')
    }
    let calls = 0
    const host = hostFor({
      brainRoot: () => join(meet, calls++ === 0 ? ROOT_A : ROOT_B),
      purgeBrain: () => {
        rmSync(join(meet, ROOT_A), { recursive: true, force: true })
        return { ok: true }
      }
    })
    expect(await createProductionErasers(host).brain!.erase()).toEqual({ outcome: 'erased', count: 0 })
    expect(existsSync(join(meet, ROOT_B))).toBe(true)
  })
})
