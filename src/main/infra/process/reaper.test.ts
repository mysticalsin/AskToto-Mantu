import { describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  reapBootSidecars,
  readRegistryRecords,
  runBootSidecarReaper,
  testOnly,
  type ProcessIdentity,
  type ReaperAdapters
} from './reaper'
import { argsFingerprint, type SidecarRecord } from './registry'

const USER_DATA = '/profile'
const LLAMA = '/bundle/Resources/llama/mac/arm64/llama-server'
const FM = '/usr/bin/fm'
const MAIN: ProcessIdentity = {
  pid: 10,
  ppid: 1,
  osStartTime: '2026-09-27T10:00:00.000Z',
  exeRealpath: '/Applications/Metis.app/Contents/MacOS/Metis',
  args: []
}

function spawned(overrides: Partial<SidecarRecord> = {}): SidecarRecord {
  const args = ['-m', '/profile/local-llm/models/qwen/model.gguf']
  return {
    kind: 'spawned',
    sessionId: 's1',
    name: 'llama-server',
    pid: 42,
    pgid: 42,
    osStartTime: '2026-09-27T09:58:00.000Z',
    exeRealpath: LLAMA,
    argsFingerprint: argsFingerprint(args),
    recordedAt: '2026-09-27T09:58:01.000Z',
    ...overrides
  }
}

function proc(overrides: Partial<ProcessIdentity> = {}): ProcessIdentity {
  return {
    pid: 42,
    ppid: 1,
    pgid: 42,
    osStartTime: '2026-09-27T09:58:00.000Z',
    exeRealpath: LLAMA,
    args: ['-m', '/profile/local-llm/models/qwen/model.gguf'],
    ...overrides
  }
}

function adapters(
  opts: { records?: SidecarRecord[]; live?: ProcessIdentity | null; list?: ProcessIdentity[] } = {}
): ReaperAdapters & { killed: number[]; audits: Array<{ event: string; detail: Record<string, unknown> }> } {
  const killed: number[] = []
  const audits: Array<{ event: string; detail: Record<string, unknown> }> = []
  return {
    killed,
    audits,
    readRegistryRecords: () => opts.records ?? [],
    processInfo: vi.fn(async () => opts.live ?? null),
    listProcesses: vi.fn(async () => opts.list ?? []),
    kill: vi.fn((pid: number) => {
      killed.push(pid)
    }),
    audit: vi.fn((event: 'sidecar.reaped' | 'sidecar.reap.skipped', detail: Record<string, unknown>) => {
      audits.push({ event, detail })
    }),
    logSkip: vi.fn()
  }
}

async function run(ad: ReaperAdapters): Promise<void> {
  await reapBootSidecars({
    userData: USER_DATA,
    currentMain: MAIN,
    llamaServerRealpath: LLAMA,
    adapters: ad
  })
}

describe('boot sidecar reaper', () => {
  it('REAP-1: skips a live PID whose OS start time differs from the registry entry', async () => {
    const ad = adapters({
      records: [spawned()],
      live: proc({ osStartTime: '2026-09-27T10:01:00.000Z' })
    })

    await run(ad)

    expect(ad.killed).toEqual([])
    expect(ad.audits).toContainEqual({
      event: 'sidecar.reap.skipped',
      detail: expect.objectContaining({ reason: 'start-time-mismatch', pid: 42 })
    })
  })

  it('REAP-2: logs corrupt registry entries and never kills from them', async () => {
    const ad = adapters({
      records: [{ ...spawned(), corrupt: true } as SidecarRecord & { corrupt: true }],
      live: proc()
    })

    await run(ad)

    expect(ad.killed).toEqual([])
    expect(ad.audits).toContainEqual({
      event: 'sidecar.reap.skipped',
      detail: expect.objectContaining({ reason: 'corrupt-registry' })
    })
  })

  it('REAP-3: skips a reused PID whose executable realpath differs', async () => {
    const ad = adapters({ records: [spawned()], live: proc({ exeRealpath: '/other/bin/llama-server' }) })

    await run(ad)

    expect(ad.killed).toEqual([])
    expect(ad.audits).toContainEqual({
      event: 'sidecar.reap.skipped',
      detail: expect.objectContaining({ reason: 'exe-mismatch', pid: 42 })
    })
  })

  it('skips a registered sidecar whose live argv no longer matches the recorded fingerprint', async () => {
    const ad = adapters({ records: [spawned()], live: proc({ args: ['-m', '/profile/local-llm/other/model.gguf'] }) })

    await run(ad)

    expect(ad.killed).toEqual([])
    expect(ad.audits).toContainEqual({
      event: 'sidecar.reap.skipped',
      detail: expect.objectContaining({ reason: 'args-mismatch', pid: 42 })
    })
  })

  it('skips a registry entry when process info returns a different PID than the one looked up', async () => {
    const ad = adapters({ records: [spawned()], live: proc({ pid: 99 }) })

    await run(ad)

    expect(ad.killed).toEqual([])
    expect(ad.audits).toContainEqual({
      event: 'sidecar.reap.skipped',
      detail: expect.objectContaining({ reason: 'pid-mismatch', pid: 42 })
    })
  })

  it('logs a process-info failure and still applies the legacy orphan rule to unregistered llama-server orphans', async () => {
    const ad = adapters({
      records: [spawned()],
      list: [proc({ pid: 74, osStartTime: '2026-09-27T09:00:00.000Z' })]
    })
    vi.mocked(ad.processInfo).mockRejectedValueOnce(new Error('proc table unavailable'))

    await run(ad)

    expect(ad.killed).toEqual([74])
    expect(ad.audits).toContainEqual({
      event: 'sidecar.reap.skipped',
      detail: expect.objectContaining({ reason: 'process-info-failed', pid: 42 })
    })
    expect(ad.audits).toContainEqual({
      event: 'sidecar.reaped',
      detail: { name: 'llama-server', pid: 74, reason: 'legacy-orphan' }
    })
  })

  it('accepts helper argv that includes argv[0] before the recorded spawn arguments', async () => {
    const ad = adapters({
      records: [spawned()],
      live: proc({ args: [LLAMA, '-m', '/profile/local-llm/models/qwen/model.gguf'] })
    })

    await run(ad)

    expect(ad.killed).toEqual([42])
    expect(ad.audits).toContainEqual({
      event: 'sidecar.reaped',
      detail: { name: 'llama-server', pid: 42, reason: 'registry' }
    })
  })

  it('skips ambiguous registry entries for the same PID and never kills either record', async () => {
    const ad = adapters({
      records: [spawned(), spawned({ osStartTime: '2026-09-27T09:59:00.000Z' })],
      live: proc()
    })

    await run(ad)

    expect(ad.killed).toEqual([])
    expect(ad.audits).toContainEqual({
      event: 'sidecar.reap.skipped',
      detail: expect.objectContaining({ reason: 'ambiguous-entry', pid: 42 })
    })
  })

  it('does not let the legacy orphan rule kill a PID already present in the registry', async () => {
    const ad = adapters({
      records: [spawned(), spawned({ osStartTime: '2026-09-27T09:59:00.000Z' })],
      live: proc(),
      list: [proc()]
    })

    await run(ad)

    expect(ad.killed).toEqual([])
    expect(ad.audits).toContainEqual({
      event: 'sidecar.reap.skipped',
      detail: expect.objectContaining({ reason: 'ambiguous-entry', pid: 42 })
    })
  })

  it('REAP-4: never applies the legacy orphan rule to /usr/bin/fm', async () => {
    const ad = adapters({
      list: [
        proc({
          pid: 77,
          exeRealpath: FM,
          args: ['-m', '/profile/local-llm/models/qwen/model.gguf'],
          osStartTime: '2026-09-27T09:00:00.000Z'
        })
      ]
    })

    await run(ad)

    expect(ad.killed).toEqual([])
    expect(ad.audits).toEqual([])
  })

  it('REAP-5: reaps only a legacy llama-server orphan matching bundle exe, userData model args, ppid 1, and pre-main start', async () => {
    const ad = adapters({
      list: [
        proc({ pid: 70, ppid: 12, osStartTime: '2026-09-27T09:00:00.000Z' }),
        proc({ pid: 71, args: ['-m', '/elsewhere/local-llm/model.gguf'], osStartTime: '2026-09-27T09:00:00.000Z' }),
        proc({ pid: 72, exeRealpath: '/tmp/llama-server', osStartTime: '2026-09-27T09:00:00.000Z' }),
        proc({ pid: 73, osStartTime: '2026-09-27T10:30:00.000Z' }),
        proc({ pid: 74, osStartTime: '2026-09-27T09:00:00.000Z' })
      ]
    })

    await run(ad)

    expect(ad.killed).toEqual([74])
    expect(ad.audits).toContainEqual({
      event: 'sidecar.reaped',
      detail: { name: 'llama-server', pid: 74, reason: 'legacy-orphan' }
    })
  })

  it('REAP-5: compares legacy orphan start times as time values, not ISO strings', async () => {
    const ad = adapters({
      list: [
        proc({ pid: 80, osStartTime: '2026-09-27T10:00:00.100Z' }),
        proc({ pid: 81, osStartTime: '2026-09-27T09:59:59.999Z' })
      ]
    })

    await reapBootSidecars({
      userData: USER_DATA,
      currentMain: { ...MAIN, osStartTime: '2026-09-27T10:00:00Z' },
      llamaServerRealpath: LLAMA,
      adapters: ad
    })

    expect(ad.killed).toEqual([81])
    expect(ad.audits).toContainEqual({
      event: 'sidecar.reaped',
      detail: { name: 'llama-server', pid: 81, reason: 'legacy-orphan' }
    })
  })

  it('resolves no realpath for a 2,000-line ps listing that has no owned sidecar', async () => {
    const lines = Array.from(
      { length: 2_000 },
      (_, i) => `${1000 + i}     1  ${1000 + i} Sun Sep 27 09:00:00 2026     /usr/libexec/daemon-${i} --flag value`
    )
    const resolveRealpath = vi.fn(async (path: string) => path)

    const out = await testOnly.parsePosixPsListing(lines.join('\n'), testOnly.isOwnedProcessName, resolveRealpath)

    expect(out).toEqual([])
    expect(resolveRealpath).not.toHaveBeenCalled()
  })

  it('resolves only owned sidecar lines of a ps listing and keeps their identity', async () => {
    const lines = [
      '  501     1   501 Sun Sep 27 09:00:00 2026     /usr/libexec/unrelated --x',
      `   74     1    74 Sun Sep 27 09:00:00 2026     ${LLAMA} -m /profile/local-llm/models/qwen/model.gguf`,
      '  502     1   502 Sun Sep 27 09:00:00 2026     /usr/bin/other'
    ]
    const resolveRealpath = vi.fn(async (path: string) => path)

    const out = await testOnly.parsePosixPsListing(lines.join('\n'), testOnly.isOwnedProcessName, resolveRealpath)

    expect(resolveRealpath).toHaveBeenCalledTimes(1)
    expect(resolveRealpath).toHaveBeenCalledWith(LLAMA)
    expect(out).toEqual([
      {
        pid: 74,
        ppid: 1,
        pgid: 74,
        osStartTime: new Date('Sun Sep 27 09:00:00 2026').toISOString(),
        exeRealpath: LLAMA,
        args: [LLAMA, '-m', '/profile/local-llm/models/qwen/model.gguf']
      }
    ])
  })

  it('filters a full ps listing by owned names but resolves every line of an explicit pid lookup', () => {
    const full = testOnly.psCandidateFilter()
    expect(full(LLAMA)).toBe(true)
    expect(full('/usr/libexec/unrelated')).toBe(false)
    expect(testOnly.psCandidateFilter([])('/usr/libexec/unrelated')).toBe(false)
    const lookup = testOnly.psCandidateFilter([501])
    expect(lookup('/usr/libexec/unrelated')).toBe(true)
    expect(lookup(LLAMA)).toBe(true)
  })

  it('requires a provable absolute userData model path for the legacy orphan rule', () => {
    expect(testOnly.legacyArgsPointAtUserModel(['-m', 'local-llm/models/qwen/model.gguf'], '/profile/local-llm/')).toBe(
      false
    )
    expect(
      testOnly.legacyArgsPointAtUserModel(['-m', '/profile/local-llm/models/qwen/model.gguf'], '/profile/local-llm/')
    ).toBe(true)
  })

  it('kills a registered sidecar only when PID, OS start time, and executable realpath all match', async () => {
    const ad = adapters({ records: [spawned()], live: proc() })

    await run(ad)

    expect(ad.killed).toEqual([42])
    expect(ad.audits).toContainEqual({
      event: 'sidecar.reaped',
      detail: { name: 'llama-server', pid: 42, reason: 'registry' }
    })
  })

  it('never reaps a sidecar this launch registered before the reaper ran behind the first show (M2-0518)', async () => {
    const ad = adapters({
      records: [spawned({ sessionId: 'current', pid: 42 }), spawned({ sessionId: 'previous', pid: 43 })],
      live: proc()
    })
    vi.mocked(ad.processInfo).mockImplementation(async (pid) => proc({ pid }))

    await reapBootSidecars({
      userData: USER_DATA,
      currentMain: MAIN,
      llamaServerRealpath: LLAMA,
      currentSessionId: 'current',
      adapters: ad
    })

    expect(ad.killed).toEqual([43])
    expect(ad.processInfo).not.toHaveBeenCalledWith(42)
  })

  it('reads append-only registries in order, preserving the before-spawn intent and complete spawned identity', () => {
    const root = mkdtempSync(join(tmpdir(), 'metis-reaper-'))
    try {
      const runDir = join(root, 'run')
      mkdirSync(runDir)
      const args = ['-m', '/profile/local-llm/models/qwen/model.gguf']
      const spawnedRecord = spawned()
      writeFileSync(
        join(runDir, 'sidecars-s1.json'),
        [
          JSON.stringify({
            kind: 'intent',
            sessionId: 's1',
            name: 'llama-server',
            argsFingerprint: argsFingerprint(args),
            recordedAt: '2026-09-27T09:58:00.000Z'
          }),
          JSON.stringify(spawnedRecord)
        ].join('\n') + '\n'
      )

      const records = readRegistryRecords(runDir)

      expect(records).toEqual([
        expect.objectContaining({
          kind: 'intent',
          sessionId: 's1',
          name: 'llama-server',
          argsFingerprint: argsFingerprint(args)
        }),
        expect.objectContaining({
          kind: 'spawned',
          name: 'llama-server',
          pid: 42,
          pgid: 42,
          osStartTime: '2026-09-27T09:58:00.000Z',
          exeRealpath: LLAMA,
          argsFingerprint: argsFingerprint(args)
        })
      ])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('REAP-STDIO-1: an observed descendant of a crashed stdio server is reaped when its identity still matches', async () => {
    const args = ['ping.exe', '-n', '300', '127.0.0.1']
    const rec = spawned({
      name: 'custom-mcp-stdio-descendant',
      pid: 77,
      exeRealpath: 'C:\\Windows\\System32\\PING.EXE',
      argsFingerprint: argsFingerprint(args)
    })
    const live = proc({ pid: 77, exeRealpath: 'C:\\Windows\\System32\\PING.EXE', args })
    const ad = adapters({ records: [rec], live })
    await run(ad)
    expect(ad.killed).toEqual([77])
  })

  it('REAP-STDIO-2: a reused pid (other start time, other executable) is never killed', async () => {
    const args = ['ping.exe', '-n', '300', '127.0.0.1']
    const rec = spawned({
      name: 'custom-mcp-stdio-descendant',
      pid: 77,
      exeRealpath: 'C:\\p\\PING.EXE',
      argsFingerprint: argsFingerprint(args)
    })
    for (const live of [
      proc({ pid: 77, exeRealpath: 'C:\\p\\PING.EXE', args, osStartTime: '2026-09-27T10:05:00.000Z' }),
      proc({ pid: 77, exeRealpath: 'C:\\other\\app.exe', args })
    ]) {
      const ad = adapters({ records: [rec], live })
      await run(ad)
      expect(ad.killed).toEqual([])
    }
  })

  it('REAP-STDIO-3: an `exited` record closes the earlier spawned record of the same session and pid only', async () => {
    const exited = {
      kind: 'exited',
      sessionId: 's1',
      name: 'custom-mcp-stdio',
      pid: 42,
      recordedAt: ''
    } as SidecarRecord
    const closed = adapters({ records: [spawned(), exited], live: proc() })
    await run(closed)
    expect(closed.killed).toEqual([])
    const otherSession = adapters({ records: [spawned(), { ...exited, sessionId: 's2' }], live: proc() })
    await run(otherSession)
    expect(otherSession.killed).toEqual([42])
    const reusedLater = adapters({ records: [exited, spawned()], live: proc() })
    await run(reusedLater)
    expect(reusedLater.killed).toEqual([42])
  })
})

describe('QA-2121 registry growth', () => {
  it('withoutExited closes a spawn only by a later exit of the same session and pid, in linear time', () => {
    const { withoutExited } = testOnly
    const exited = (over: Partial<SidecarRecord>): SidecarRecord => ({ ...spawned(over), kind: 'exited' })
    expect(
      withoutExited([
        exited({ pid: 1 }), // before the spawn: does not close it
        spawned({ pid: 1 }),
        spawned({ pid: 2 }),
        exited({ pid: 2 }),
        spawned({ pid: 3, sessionId: 's2' }),
        exited({ pid: 3 }) // another session
      ]).map((r) => [r.sessionId, r.pid])
    ).toEqual([
      ['s1', 1],
      ['s2', 3]
    ])
    const many: SidecarRecord[] = []
    for (let pid = 1; pid <= 40_000; pid++) many.push(spawned({ pid }), exited({ pid }))
    const started = Date.now()
    expect(withoutExited(many)).toEqual([])
    expect(Date.now() - started).toBeLessThan(1500)
  })

  it('prunes registry files of previous sessions with no remaining live candidate, never the current one', async () => {
    const root = mkdtempSync(join(tmpdir(), 'metis-reaper-prune-'))
    try {
      const runDir = join(root, 'run')
      mkdirSync(runDir)
      const file = (id: string) => join(runDir, `sidecars-${id}.json`)
      const line = (over: Partial<SidecarRecord>) => `${JSON.stringify(spawned(over))}\n`
      writeFileSync(file('dead'), line({ sessionId: 'dead', pid: 42 })) // process gone
      writeFileSync(file('cur'), line({ sessionId: 'cur', pid: 42 })) // current session
      writeFileSync(file('stuck'), line({ sessionId: 'stuck', pid: 77 })) // live and cannot be killed
      writeFileSync(file('torn'), `${line({ sessionId: 'torn', pid: 43 })}{not json\n`) // unreadable line
      const base = adapters({ live: null })
      const ad: ReaperAdapters = {
        ...base,
        readRegistryRecords,
        removeRegistryFile: (dir, id) => rmSync(join(dir, `sidecars-${id}.json`)),
        processInfo: vi.fn(async (pid: number) => (pid === 77 ? proc({ pid: 77 }) : null)),
        kill: vi.fn((pid: number) => {
          if (pid === 77) throw new Error('EPERM')
        })
      }
      await reapBootSidecars({
        userData: root,
        currentMain: MAIN,
        llamaServerRealpath: LLAMA,
        currentSessionId: 'cur',
        adapters: ad
      })
      expect(existsSync(file('dead'))).toBe(false)
      expect(existsSync(file('cur'))).toBe(true)
      expect(existsSync(file('stuck'))).toBe(true)
      expect(existsSync(file('torn'))).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('boot reaper entry point orders cheap checks before process identity (FR-013)', () => {
  function deps(opts: { llama: string | null; records: SidecarRecord[]; platform?: NodeJS.Platform }) {
    return {
      llamaRealpath: vi.fn(() => opts.llama),
      readRegistryRecords: vi.fn(() => opts.records),
      processInfo: vi.fn(async () => MAIN as ProcessIdentity | null),
      reap: vi.fn(async () => {}),
      platform: opts.platform ?? ('win32' as NodeJS.Platform)
    }
  }

  it('004-US1-AS2: no llama runtime -> the process-identity function is never called', async () => {
    const d = deps({ llama: null, records: [spawned()] })
    await runBootSidecarReaper(USER_DATA, d)
    expect(d.processInfo).not.toHaveBeenCalled()
    expect(d.reap).not.toHaveBeenCalled()
  })

  it('004-US1-AS2: Windows, runtime but no registry records -> the process-identity function is never called', async () => {
    const d = deps({ llama: LLAMA, records: [] })
    await runBootSidecarReaper(USER_DATA, d)
    expect(d.processInfo).not.toHaveBeenCalled()
    expect(d.reap).not.toHaveBeenCalled()
  })

  it.each([
    'darwin',
    'linux'
  ] as const)('004-US1-AS3: %s, runtime but no registry records -> still reaps, so legacy ppid-1 orphans are found', async (platform) => {
    const d = deps({ llama: LLAMA, records: [], platform })
    await runBootSidecarReaper(USER_DATA, d)
    expect(d.processInfo).toHaveBeenCalledWith(process.pid)
    expect(d.reap).toHaveBeenCalledWith(expect.objectContaining({ currentMain: MAIN, llamaServerRealpath: LLAMA }))
  })

  it('004-US1-AS3: runtime and records -> identity is read and reaping proceeds as before', async () => {
    const d = deps({ llama: LLAMA, records: [spawned()] })
    await runBootSidecarReaper(USER_DATA, d)
    expect(d.processInfo).toHaveBeenCalledWith(process.pid)
    expect(d.reap).toHaveBeenCalledWith(
      expect.objectContaining({ userData: USER_DATA, currentMain: MAIN, llamaServerRealpath: LLAMA })
    )
  })

  it('keeps the warning path: a failing identity lookup does not throw and nothing is reaped', async () => {
    const d = deps({ llama: LLAMA, records: [spawned()] })
    d.processInfo.mockRejectedValueOnce(new Error('boom'))
    await expect(runBootSidecarReaper(USER_DATA, d)).resolves.toBeUndefined()
    expect(d.reap).not.toHaveBeenCalled()
  })
})
