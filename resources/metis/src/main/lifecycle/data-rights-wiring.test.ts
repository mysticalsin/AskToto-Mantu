import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConfirmResult, ErasureReceipt } from '@shared/data-rights'
import type { ErasureHost } from '../features/data-rights'
import type { AuthorizeSender } from '../ipc/sender-auth'
import { configureErasureFence } from '../memory-partition/erasure-fence'
import { bootstrapDataRights } from './data-rights-wiring'

const A = 'a'.repeat(24)
const B = 'b'.repeat(24)

const roots: string[] = []
afterEach(() => {
  configureErasureFence(null)
  while (roots.length) rmSync(roots.pop() as string, { recursive: true, force: true })
})

function dir(): string {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'synthetic-erasure-wiring-')))
  roots.push(path)
  return path
}

const put = (path: string): void => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, 'synthetic')
}

type Deleted = { ok: boolean; deleted: number; failed: number }

/** Two owners on one profile: the erasure is confirmed for A, then another partition comes into force mid-run. */
function setup() {
  const user = dir()
  const meet = dir()
  let current: string | null = A
  let deleteMeetingsCalls = 0
  let meetingsCheck: (() => boolean) | null = null
  let release: (value: Deleted) => void = () => undefined
  const deferred = new Promise<Deleted>((resolve) => {
    release = resolve
  })
  const root = (): string => (current === A ? `.brain-p-${A}` : current === B ? `.brain-p-${B}` : '.brain-closed')
  const host: ErasureHost = {
    userData: () => user,
    partitionId: () => current,
    meetingsFolder: () => meet,
    brainRoot: () => join(meet, root()),
    deleteMeetings: (ownerCurrent?: () => boolean) => {
      deleteMeetingsCalls += 1
      meetingsCheck = ownerCurrent ?? null
      return deferred
    },
    meetingCount: async () => 0,
    purgeBrain: () => {
      rmSync(join(meet, root()), { recursive: true, force: true })
      return { ok: true }
    },
    removeWiki: () => ({ ok: true }),
    purgeGraph: () => undefined,
    clearArtifacts: () => undefined,
    clearHistoryCache: () => undefined,
    clearTaskBrowserProfile: async () => true,
    purgeOperatorQueue: () => undefined,
    clearMainLog: async () => undefined,
    clearRendererStorage: async () => undefined,
    runCredentialCleanup: async () => ({ failed: 0 })
  }
  for (const pid of [A, B]) {
    put(join(user, 'assistants', `${pid}.bin`))
    put(join(user, 'user-memory', `${pid}.um1`))
    put(join(meet, `.brain-p-${pid}`, 'x'))
  }
  const service = bootstrapDataRights({
    ipcMain: { handle: () => undefined },
    authorizeSender: (() => null) as unknown as AuthorizeSender,
    requireAuth: () => true,
    ownerSession: {
      currentOwnerKey: () => 'owner',
      currentTenantKey: () => 'tenant',
      onRevoked: () => () => undefined
    },
    userDataPath: () => user,
    hasOpenSession: () => false,
    host,
    quiesce: async () => undefined,
    exportDeps: {
      listMeetingFiles: async () => [],
      readMeeting: async () => ({ status: 'unreadable' }),
      extraRecords: async () => [],
      exportDirectory: async () => {
        throw new Error('not called')
      },
      appVersion: () => '0'
    },
    audit: () => undefined,
    partition: () => current,
    onPartitionChange: () => () => undefined,
    now: () => 1_000
  })
  return {
    user,
    meet,
    service,
    calls: () => deleteMeetingsCalls,
    meetingsCheck: () => meetingsCheck?.() ?? null,
    switchTo: (pid: string | null) => {
      current = pid
    },
    release
  }
}

async function confirmThenSwitch(next: string | null) {
  const s = setup()
  const p = await s.service.preview()
  if (!p.ok) throw new Error('preview refused')
  const run = s.service.confirm({ proposalId: p.proposalId, previewHash: p.previewHash })
  await vi.waitFor(() => expect(s.calls()).toBe(1))
  const checkBefore = s.meetingsCheck()
  s.switchTo(next)
  const checkAfter = s.meetingsCheck()
  s.release({ ok: true, deleted: 0, failed: 0 })
  const r: ConfirmResult = await run
  return { ...s, r, checkBefore, checkAfter }
}

const outcomeOf = (receipt: ErasureReceipt, store: string) => receipt.stores.find((s) => s.store === store)?.outcome

const fenceNames = (user: string, pid: string): boolean =>
  Object.keys(JSON.parse(readFileSync(join(user, 'identity', 'erasures.v1.json'), 'utf8')).fences).includes(pid)

describe('data-rights wiring: the erasure stays pinned to the owner who confirmed it', () => {
  it('another account signing in mid-erasure keeps its own partition and the receipt says the owner changed', async () => {
    const { user, meet, r } = await confirmThenSwitch(B)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(existsSync(join(user, 'assistants', `${B}.bin`))).toBe(true)
    expect(existsSync(join(user, 'user-memory', `${B}.um1`))).toBe(true)
    expect(existsSync(join(meet, `.brain-p-${B}`))).toBe(true)
    for (const store of ['assistants', 'user-memory', 'brain']) {
      expect(outcomeOf(r.receipt, store), store).toBe('failed')
    }
    expect(r.receipt.exceptions).toContainEqual({ store: 'brain', code: 'owner-changed' })
    expect(r.receipt.failed).toBeGreaterThan(0)
    expect(fenceNames(user, A)).toBe(true)
  })

  it('a sign-out mid-erasure never reports the brain erased while the store is still there', async () => {
    const { user, meet, r } = await confirmThenSwitch(null)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(existsSync(join(meet, `.brain-p-${A}`))).toBe(true)
    for (const store of ['brain', 'brain-backup', 'brain-preserved']) {
      expect(outcomeOf(r.receipt, store), store).toBe('failed')
    }
    expect(existsSync(join(user, 'assistants', `${A}.bin`))).toBe(true)
    expect(fenceNames(user, A)).toBe(true)
  })

  it('an erasure with no owner change erases every store of the confirming owner and reports nothing failed', async () => {
    const { user, meet, r } = await confirmThenSwitch(A)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(existsSync(join(user, 'assistants', `${A}.bin`))).toBe(false)
    expect(existsSync(join(user, 'user-memory', `${A}.um1`))).toBe(false)
    expect(existsSync(join(meet, `.brain-p-${A}`))).toBe(false)
    expect(existsSync(join(user, 'assistants', `${B}.bin`))).toBe(true)
    expect(existsSync(join(user, 'user-memory', `${B}.um1`))).toBe(true)
    expect(existsSync(join(meet, `.brain-p-${B}`))).toBe(true)
    expect(r.receipt.failed).toBe(0)
    expect(r.receipt.exceptions.map((e) => e.code)).not.toContain('owner-changed')
    expect(fenceNames(user, A)).toBe(true)
  })

  it('the meetings sweep is told the moment the owner changes', async () => {
    const { checkBefore, checkAfter } = await confirmThenSwitch(B)
    expect(checkBefore).toBe(true)
    expect(checkAfter).toBe(false)
  })
})
