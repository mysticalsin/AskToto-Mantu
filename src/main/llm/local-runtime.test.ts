import { describe, it, expect, afterEach, vi } from 'vitest'
import { readFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import type { EventEmitter } from 'node:events'

// local-runtime.ts imports auditLog from ../logger, which imports `app` from electron — mock both so the
// module loads under plain Node (mirrors dust.test.ts's mocking style for the same import chain).
vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => '/tmp' } }))
vi.mock('../logger', () => ({ mainLog: { info: vi.fn(), warn: vi.fn() }, auditLog: vi.fn() }))

afterEach(() => {
  vi.unstubAllEnvs()
})

import {
  buildSpawnArgs,
  parseBoundPort,
  resolveBinaryPath,
  start,
  stop,
  isRunning,
  sessionKey,
  baseURL
} from './local-runtime'
import { LOCAL_MODELS, spawnProfileFor } from './local-models'
import { formatCommand, releasePlans } from '../../../scripts/release/orchestrate.mjs'

const REPO_ROOT = process.cwd()

// MQA-248: ModelPaths/SpawnArgsInput gained ctxSize/parallel/gpuLayers when the sidecar learned to size
// itself to the machine. Five call sites here still passed only { gguf, mmproj } — the identical omission
// that shipped `-c undefined` into a tagged release, and the third file found carrying it. Derived from
// production's own profile so it cannot drift again.
const SPAWN_PROFILE = spawnProfileFor(LOCAL_MODELS[LOCAL_MODELS.length - 1], 16, 8)

describe('buildSpawnArgs', () => {
  // The spawn contract (PLAN.md §4.4) is IDENTICAL on mac and win — parameterize over both platforms to
  // prove that invariant explicitly rather than assuming it.
  it.each(['mac', 'win'] as const)('produces the exact sidecar flag set on %s', () => {
    // Threads pinned (4) — buildSpawnArgs defaults them from the LIVE machine's core count, and a golden
    // list that varies by hardware is not a contract. MQA-270 (B5) added -t/-tb/--threads-http; (B1)
    // made the projector conditional — vision:false is the new text-only default, spawning --no-mmproj.
    const args = buildSpawnArgs(
      {
        gguf: '/models/model.gguf',
        mmproj: '/models/mmproj.gguf',
        ctxSize: 65536,
        parallel: 2,
        gpuLayers: 99
      },
      4
    )
    expect(args).toEqual([
      '-m',
      '/models/model.gguf',
      '--no-mmproj',
      '--host',
      '127.0.0.1',
      '--port',
      '0',
      '-c',
      '65536',
      '--parallel',
      '2',
      '--cache-ram',
      '128',
      '-ngl',
      '99',
      '-t',
      '4',
      '-tb',
      '4',
      '--threads-http',
      '2',
      '--no-ui',
      '--jinja',
      '--reasoning',
      'off'
    ])
  })

  it.each(['mac', 'win'] as const)('the spawn never carries the projector path on %s', () => {
    const args = buildSpawnArgs(
      {
        gguf: '/models/model.gguf',
        mmproj: '/models/mmproj.gguf',
        ctxSize: 65536,
        parallel: 2,
        gpuLayers: 99
      },
      4
    )
    expect(args).toContain('--no-mmproj')
    expect(args).not.toContain('--mmproj')
    expect(args).not.toContain('/models/mmproj.gguf')
  })

  it('passes the per-model context window through rather than a hardcoded one', () => {
    // Context is per-model (local-models.ts LocalModelEntry.ctxSize) because the KV cache, not the
    // weights, is what decides whether a bigger model fits a small machine.
    expect(
      buildSpawnArgs({ gguf: 'g', mmproj: 'm', ctxSize: 16384, parallel: 2, gpuLayers: 99 })
    ).toContain('16384')
    expect(
      buildSpawnArgs({ gguf: 'g', mmproj: 'm', ctxSize: 65536, parallel: 2, gpuLayers: 99 })
    ).toContain('65536')
  })

  it('never includes --cache-reuse (disabled upstream for multimodal loads — PLAN.md §3)', () => {
    const args = buildSpawnArgs({ gguf: 'g', mmproj: 'm', ctxSize: 65536, parallel: 2, gpuLayers: 99 })
    expect(args).not.toContain('--cache-reuse')
  })

  it('splits the context evenly across the two slots and caps host prompt-cache RAM at 128 MiB', () => {
    // The per-slot budget follows the model's own window now: 65536 -> 32768 each for the small model,
    // 16384 -> 8192 each for the 4B, whose KV cache is what a small machine actually feels.
    const args = buildSpawnArgs({ gguf: 'g', mmproj: 'm', ctxSize: 65536, parallel: 2, gpuLayers: 99 })
    const totalContext = Number(args[args.indexOf('-c') + 1])
    const slots = Number(args[args.indexOf('--parallel') + 1])
    expect(totalContext / slots).toBe(32768)
    expect(args.slice(args.indexOf('--cache-ram'), args.indexOf('--cache-ram') + 2)).toEqual(['--cache-ram', '128'])
  })

  it('never puts the api key on argv — it travels via the LLAMA_API_KEY env var instead (ps-visibility fix)', () => {
    const args = buildSpawnArgs({ gguf: 'g', mmproj: 'm', ...SPAWN_PROFILE })
    expect(args).not.toContain('--api-key')
    // SpawnArgsInput has no apiKey field at all (enforced at compile time) — the key is only ever
    // handed to the child via spawn()'s env option (see spawnAndWaitHealthy), never argv.
  })
})

describe('resolveBinaryPath', () => {
  it('mac: a single candidate under the running arch, not the other one', () => {
    const candidates = resolveBinaryPath('mac')
    expect(candidates).toHaveLength(1)
    expect(candidates[0].variant).toBe('mac')
    // The universal package ships both arches; the runtime must pick the slice it is executing as.
    // Asserting only the suffix would pass on a build that hardcoded a single arch, which is the
    // regression that leaves Métis Local dead on half the install base.
    expect(candidates[0].path.endsWith(join('mac', process.arch, 'llama-server'))).toBe(true)
    const otherArch = process.arch === 'arm64' ? 'x64' : 'arm64'
    expect(candidates[0].path).not.toContain(join('mac', otherArch))
  })

  it('win: Vulkan first, CPU fallback second, both ending in llama-server.exe', () => {
    const candidates = resolveBinaryPath('win')
    expect(candidates).toHaveLength(2)
    expect(candidates[0].variant).toBe('vulkan')
    expect(candidates[0].path.endsWith(join('win', 'vulkan', 'llama-server.exe'))).toBe(true)
    expect(candidates[1].variant).toBe('cpu')
    expect(candidates[1].path.endsWith(join('win', 'cpu', 'llama-server.exe'))).toBe(true)
  })
})

describe('parseBoundPort', () => {
  it('extracts the port from the exact llama-server startup log line (live spike text, PLAN.md §4.4)', () => {
    const line = '0.00.787.103 I srv  llama_server: listening on http://127.0.0.1:60657'
    expect(parseBoundPort(line)).toBe(60657)
  })

  it('finds the line inside a larger multi-line buffer (real stdout carries model-load logging first)', () => {
    const buffer = [
      "0.00.050.937 I srv    load_model: loading model 'Qwen3.5-0.8B-UD-Q4_K_XL.gguf'",
      '0.00.776.143 I srv    load_model: initializing, n_slots = 2, n_ctx_slot = 32768',
      '0.00.787.103 I srv  llama_server: listening on http://127.0.0.1:60310'
    ].join('\n')
    expect(parseBoundPort(buffer)).toBe(60310)
  })

  it('returns null when no port line is present', () => {
    expect(parseBoundPort('some unrelated log output')).toBeNull()
  })
})

describe('check-llama-sidecar.mjs (guard script)', () => {
  it('exits 1 naming BOTH mac arches when the sidecars are missing', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'llama-guard-'))
    try {
      const result = spawnSync('node', [join(REPO_ROOT, 'scripts', 'check-llama-sidecar.mjs'), 'mac'], {
        cwd: tmp,
        encoding: 'utf8'
      })
      expect(result.status).toBe(1)
      expect(result.stderr).toMatch(/Missing local-LLM sidecar binaries/)
      // The mac package is universal, so the guard has to fail on EITHER arch being absent — a build
      // that provisioned only the host arch would otherwise sail through and ship Métis Local dead on
      // every Mac of the other kind. Naming both proves the guard covers the pair, not just one.
      expect(result.stderr).toContain(join('resources', 'llama', 'mac', 'arm64', 'llama-server'))
      expect(result.stderr).toContain(join('resources', 'llama', 'mac', 'x64', 'llama-server'))
      expect(result.stderr).toMatch(/fetch-llama-server\.mjs mac/)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('exits 1 for a Windows target missing the vulkan OR cpu binary', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'llama-guard-win-'))
    try {
      const result = spawnSync('node', [join(REPO_ROOT, 'scripts', 'check-llama-sidecar.mjs'), 'win'], {
        cwd: tmp,
        encoding: 'utf8'
      })
      expect(result.status).toBe(1)
      expect(result.stderr).toMatch(/Missing local-LLM sidecar binaries/)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })
})

describe('packaging wiring (mechanical — missing wiring fails this suite)', () => {
  const REQUIRED_SCRIPT_KEYS = [
    'predist',
    'predist:win',
    'dist:local',
    'dist:win:appx',
    'release',
    'release:win',
    'release:mas',
    'release:win:store'
  ] as const

  function expandScript(key: string, scripts: Record<string, string>, seen = new Set<string>()): string {
    const releaseTarget: Record<string, keyof typeof releasePlans> = {
      release: 'mac',
      'release:win': 'win',
      'release:mas': 'mas',
      'release:win:store': 'win-store'
    }
    if (releaseTarget[key]) return releasePlans[releaseTarget[key]].map(formatCommand).join(' && ')
    if (seen.has(key)) throw new Error(`Cyclic npm script alias: ${[...seen, key].join(' -> ')}`)
    const script = scripts[key]
    if (!script) return ''
    const alias = /^npm run ([\w:-]+)$/.exec(script)?.[1]
    if (!alias) return script
    return `${script} && ${expandScript(alias, scripts, new Set([...seen, key]))}`
  }

  it('chains fetch-llama-server.mjs + check-llama-sidecar.mjs into every electron-builder script path', () => {
    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> }
    for (const key of REQUIRED_SCRIPT_KEYS) {
      expect(pkg.scripts[key], `package.json scripts.${key} is missing`).toBeTruthy()
      const expanded = expandScript(key, pkg.scripts)
      expect(expanded, `scripts.${key} does not run fetch-llama-server.mjs`).toContain('fetch-llama-server.mjs')
      expect(expanded, `scripts.${key} does not run check-llama-sidecar.mjs`).toContain('check-llama-sidecar.mjs')
    }
  })

  it('build.yml caches resources/llama (keyed on fetch-llama-server.mjs) and runs the guard on BOTH platform jobs', () => {
    const yml = readFileSync(join(REPO_ROOT, '.github', 'workflows', 'build.yml'), 'utf8')
    const macStart = yml.indexOf('build-macos:')
    const winStart = yml.indexOf('build-windows:')
    expect(macStart, 'build-macos job not found').toBeGreaterThan(-1)
    expect(winStart, 'build-windows job not found').toBeGreaterThan(-1)
    const macJob = yml.slice(macStart, winStart)
    const winJob = yml.slice(winStart)

    for (const [name, job] of [
      ['macOS', macJob],
      ['Windows', winJob]
    ] as const) {
      expect(job, `${name} job doesn't cache resources/llama`).toMatch(/resources\/llama/)
      expect(job, `${name} job's cache key doesn't include fetch-llama-server.mjs`).toMatch(
        /hashFiles\('scripts\/fetch-llama-server\.mjs'\)/
      )
    }
    // The guard runs via predist/predist:win (npm pre-hooks, asserted above) plus dist:win:appx's own
    // inline chain — confirm both jobs actually invoke the npm scripts that carry it.
    expect(macJob, 'macOS job does not run npm run dist').toContain('npm run dist')
    expect(winJob, 'Windows job does not run npm run dist:win').toContain('npm run dist:win')
    expect(winJob, 'Windows job does not run npm run dist:win:appx').toContain('npm run dist:win:appx')
  })
})

describe('start() integration — real binary + real Qwen3.5-0.8B model', () => {
  // This test SPAWNS the binary, so it needs the slice this process can actually execute — the
  // universal package's other arch is present on disk but would fail with an exec-format error.
  const macBinary = join(REPO_ROOT, 'resources', 'llama', 'mac', process.arch, 'llama-server')
  const gguf = '/Users/example-owner/local-models/llama-spike/Qwen3.5-0.8B-UD-Q4_K_XL.gguf'
  const mmproj = '/Users/example-owner/local-models/llama-spike/mmproj-F16.gguf'

  const missing: string[] = []
  if (!existsSync(macBinary)) missing.push(`mac binary (${macBinary})`)
  if (!existsSync(gguf)) missing.push(`gguf model (${gguf})`)
  if (!existsSync(mmproj)) missing.push(`mmproj (${mmproj})`)
  const ready = missing.length === 0
  const title = ready
    ? 'spawns the real sidecar, parses the ephemeral port, reaches health 200, then stops cleanly'
    : `skipped — missing: ${missing.join('; ')}`
  const run = ready ? it : it.skip

  run(
    title,
    async () => {
      // MQA: ModelPaths gained ctxSize/parallel/gpuLayers when the sidecar became machine-sized
      // (local-models.ts spawnProfileFor). This call site was not updated, so buildSpawnArgs emitted
      // the literal `-c undefined` and llama-server died with `stoi: no conversion` before ever
      // becoming healthy. Typecheck could not catch it — tsconfig.node.json excludes **/*.test.ts.
      // Derive the profile the way production does (local.ts) rather than hardcoding numbers, so a
      // future sizing change cannot silently desynchronise this test from the shipped path again.
      const entry = LOCAL_MODELS.find((m) => m.id === 'qwen3.5-0.8b')
      if (!entry) throw new Error('qwen3.5-0.8b is no longer a known local model; update this test')
      await start({ gguf, mmproj, ...spawnProfileFor(entry, 16, 8) }, 'mac')
      try {
        expect(isRunning()).toBe(true)
        expect(sessionKey()).toMatch(/^[0-9a-f]{64}$/)
        const base = new URL(baseURL())
        const health = await fetch(`${base.protocol}//${base.host}/health`)
        expect(health.status).toBe(200)
        // Proves the api key actually reached the child via the LLAMA_API_KEY env var (FIX 2): a
        // request without the key is rejected by /v1/chat/completions (llama-server leaves /v1/models
        // and /health unauthenticated regardless of --api-key, so those two can't prove this), and the
        // SAME key sessionKey() hands to real requests is accepted — round-tripping through the real
        // spawned process, not a mock. max_tokens: 1 mirrors prewarm()'s minimal-cost request shape.
        const body = JSON.stringify({ model: 'local', messages: [{ role: 'user', content: 'hi' }], max_tokens: 1 })
        const headers = { 'content-type': 'application/json' }
        const unauthed = await fetch(`${base.protocol}//${base.host}/v1/chat/completions`, {
          method: 'POST',
          headers,
          body
        })
        expect(unauthed.status).toBe(401)
        const authed = await fetch(`${base.protocol}//${base.host}/v1/chat/completions`, {
          method: 'POST',
          headers: { ...headers, authorization: `Bearer ${sessionKey()}` },
          body
        })
        expect(authed.status).toBe(200)
      } finally {
        stop()
      }
      expect(isRunning()).toBe(false)
    },
    60_000
  )
})

// ─── Startup hardening (faked child process) ──────────────────────────────────────────────────────────
// The two blocks below need a faked `node:child_process` + `fetch` so the "spawn -> listening line ->
// health" timing is controllable. The real-binary integration block above must keep the REAL spawn, and
// vi.mock() is file-scoped + hoisted — so load a private, freshly-registered copy of local-runtime via
// vi.resetModules() + vi.doMock() instead (the same fake-proc shape local-runtime.concurrency.test.ts
// uses). Each load also yields pristine module-level state — the sticky CPU pin and the restart budget
// both live for the life of the module, and these tests depend on starting from zero.

interface FakeProc {
  stdout: EventEmitter
  stderr: EventEmitter
  killed: boolean
  kill: ReturnType<typeof vi.fn>
  emit: (event: string, ...args: unknown[]) => boolean
}

interface Harness {
  runtime: typeof import('./local-runtime')
  logger: typeof import('../logger')
  procs: FakeProc[]
  calls: Array<{ path: string; args: string[] }>
  waitForSpawn(procIndex: number): Promise<void>
  registry: {
    recordSidecarIntent: ReturnType<typeof vi.fn>
    recordSidecarSpawned: ReturnType<typeof vi.fn>
    recordSidecarSupervisedSpawned: ReturnType<typeof vi.fn>
  }
}

async function loadIsolatedRuntime(
  options: {
    spawnedRegistryWrite?: Promise<void>
    supervisorMode?: 'real' | 'async-fallback' | 'supervised'
    totalMemBytes?: number
  } = {}
): Promise<Harness> {
  vi.resetModules()
  if (options.totalMemBytes !== undefined) {
    const mockedTotalMem = options.totalMemBytes
    vi.doMock('node:os', async (importOriginal) => ({
      ...(await importOriginal<typeof import('node:os')>()),
      totalmem: () => mockedTotalMem
    }))
  } else {
    vi.doUnmock('node:os')
  }
  const procs: FakeProc[] = []
  const calls: Array<{ path: string; args: string[] }> = []
  const spawnWaiters = new Map<number, Array<() => void>>()
  const waitForSpawn = (procIndex: number): Promise<void> => {
    if (procs[procIndex]) return Promise.resolve()
    // Observe the fake spawn directly: polling timers cannot advance under the port-line test's clock.
    return new Promise((resolve) => {
      const waiters = spawnWaiters.get(procIndex) ?? []
      waiters.push(resolve)
      spawnWaiters.set(procIndex, waiters)
    })
  }
  const registry = {
    recordSidecarIntent: vi.fn(),
    recordSidecarSpawned: vi.fn(() => options.spawnedRegistryWrite ?? Promise.resolve()),
    recordSidecarSupervisedSpawned: vi.fn(() => options.spawnedRegistryWrite ?? Promise.resolve())
  }
  vi.doMock('../infra/process/registry', () => registry)
  vi.doMock('node:child_process', async () => {
    const { EventEmitter: EE } = await import('node:events')
    const spawn = vi.fn((path: string, args: string[]) => {
      const proc = new EE() as unknown as FakeProc
      proc.stdout = new EE()
      proc.stderr = new EE()
      proc.killed = false
      proc.kill = vi.fn(() => {
        if (proc.killed) return
        proc.killed = true
        queueMicrotask(() => proc.emit('exit', null, 'SIGKILL'))
      })
      procs.push(proc)
      calls.push({ path, args })
      const procIndex = procs.length - 1
      const waiters = spawnWaiters.get(procIndex) ?? []
      spawnWaiters.delete(procIndex)
      for (const resolve of waiters) resolve()
      return proc
    })
    return { spawn }
  })
  // Every candidate binary must "exist" so the loop never short-circuits on the missing-binary path —
  // only spawn/health timing matters here. The integration block above resolved node:fs at file load,
  // so its real existsSync is unaffected.
  vi.doMock('node:fs', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:fs')>()
    return { ...actual, existsSync: () => true }
  })
  vi.doUnmock('../infra/process/supervisor')
  // The real supervisor defaults to on for darwin; these tests assert the plain direct spawn, so ask for off.
  if (options.supervisorMode === undefined || options.supervisorMode === 'real') {
    vi.stubEnv('METIS_SUPERVISION', 'off')
  }
  if (options.supervisorMode === 'async-fallback') {
    vi.doMock('../infra/process/supervisor', async () => {
      const childProcess = await import('node:child_process')
      return {
        spawnSidecarProcess: vi.fn(
          (
            name: 'llama-server',
            command: string,
            args: readonly string[],
            spawnOptions: import('node:child_process').SpawnOptions,
            audit: (event: string, fields: Record<string, unknown>) => void,
            _env?: NodeJS.ProcessEnv,
            _platform?: NodeJS.Platform,
            hooks?: {
              onUnsupervisedFallbackSpawned?: (child: import('node:child_process').ChildProcess) => Promise<void> | void
            }
          ) => {
            const child = childProcess.spawn(command, [...args], spawnOptions)
            const fallbackRecorded = Promise.resolve(hooks?.onUnsupervisedFallbackSpawned?.(child))
            audit('sidecar.unsupervised', {
              name,
              reason: 'wrapper-setup-failed',
              error: 'code=125, signal=null'
            })
            return {
              child,
              supervised: true,
              waitForUnsupervisedFallback: () => fallbackRecorded
            }
          }
        ),
        stopSidecarProcess: vi.fn((child: import('node:child_process').ChildProcess) => {
          child.kill('SIGKILL')
        }),
        markSidecarProcessUsable: vi.fn()
      }
    })
  }
  if (options.supervisorMode === 'supervised') {
    vi.doMock('../infra/process/supervisor', async () => {
      const childProcess = await import('node:child_process')
      return {
        spawnSidecarProcess: vi.fn(
          (
            _name: string,
            command: string,
            args: readonly string[],
            spawnOptions: import('node:child_process').SpawnOptions
          ) => ({
            child: childProcess.spawn(command, [...args], spawnOptions),
            supervised: true,
            waitForUnsupervisedFallback: () => Promise.resolve(),
            wrapperLaunch: { executable: '/helper/metis-mac-helper', args: ['supervise', '--', command, ...args] }
          })
        ),
        stopSidecarProcess: vi.fn((child: import('node:child_process').ChildProcess) => {
          child.kill('SIGKILL')
        }),
        markSidecarProcessUsable: vi.fn()
      }
    })
  }
  // Imported from the freshly-reset registry so both objects are the ones the isolated runtime actually
  // holds — the module-level vi.mock factories re-run on reset and hand out new vi.fn()s.
  const runtime = await import('./local-runtime')
  const logger = await import('../logger')
  return { runtime, logger, procs, calls, waitForSpawn, registry }
}

async function emitListening(h: Harness, procIndex: number, port: number): Promise<void> {
  await h.waitForSpawn(procIndex)
  h.procs[procIndex].stdout.emit(
    'data',
    Buffer.from(`0.00.787.103 I srv llama_server: listening on http://127.0.0.1:${port}\n`)
  )
}

async function waitUntil(cond: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!cond()) {
    if (Date.now() > deadline) throw new Error('waitUntil timed out')
    await new Promise((r) => setTimeout(r, 1))
  }
}

describe('port-line timeout — a sidecar that starts but never reports a listening port', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('rejects once the port-line budget expires instead of waiting forever, and kills the child', async () => {
    const h = await loadIsolatedRuntime()
    vi.stubGlobal('fetch', async () => ({ status: 200 }))
    // Only the timers are faked: pollHealth's Date.now() and the fake proc's queueMicrotask must stay real.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    let outcome: 'resolved' | 'rejected' | undefined
    let err: unknown
    void h.runtime.start({ gguf: '/m/a.gguf', mmproj: '/m/a.mmproj', ...SPAWN_PROFILE }, 'mac').then(
      () => {
        outcome = 'resolved'
      },
      (e) => {
        outcome = 'rejected'
        err = e
      }
    )

    // The child spawned fine — it just never prints "listening on http://127.0.0.1:<port>" (wrong build,
    // GPU driver stall, a llama.cpp log-format change). Nothing else settles this promise: the
    // HEALTH_BUDGET_MS deadline only starts counting once that line has been parsed.
    await h.waitForSpawn(0)
    expect(h.calls).toHaveLength(1)
    h.procs[0].stdout.emit('data', Buffer.from('0.00.050.937 I srv load_model: loading model\n'))

    // A slow-but-healthy cold start (Defender scan + GGUF read off a cold disk) must NOT be cut off: the
    // budget is deliberately generous, so nothing may settle before it elapses.
    await vi.advanceTimersByTimeAsync(59_000)
    expect(outcome).toBeUndefined()

    await vi.advanceTimersByTimeAsync(2_000)
    for (let i = 0; i < 5; i++) await Promise.resolve()

    // FAILS before the fix: with no port-line timeout `outcome` is still undefined here — start() stays
    // pending forever and Métis Local is permanently wedged with no error surfaced to the user.
    expect(outcome).toBe('rejected')
    expect(String(err)).toMatch(/never reported a listening port within 60000ms/)
    expect(String(err)).toMatch(/load_model: loading model/) // the tail is carried for diagnosis
    // Killed AND reaped — no orphan llama-server survives the timeout holding the model's RAM.
    expect(h.procs[0].kill).toHaveBeenCalledWith('SIGKILL')
    expect(h.procs[0].killed).toBe(true)
    expect(h.calls).toHaveLength(1)
    expect(h.runtime.getState()).toBe('stopped')
    expect(h.runtime.isRunning()).toBe(false)
  })
})

describe('sidecar registry ordering', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('does not report the sidecar as started until the spawned identity record has landed', async () => {
    let releaseRegistryWrite!: () => void
    const registryWrite = new Promise<void>((resolve) => {
      releaseRegistryWrite = resolve
    })
    const h = await loadIsolatedRuntime({ spawnedRegistryWrite: registryWrite })
    vi.stubGlobal('fetch', async () => ({ status: 200 }))

    let resolved = false
    const started = h.runtime
      .start({ gguf: '/m/a.gguf', mmproj: '/m/a.mmproj', ...SPAWN_PROFILE }, 'mac')
      .then(() => {
        resolved = true
      })
    await emitListening(h, 0, 55901)
    await waitUntil(() => h.registry.recordSidecarSpawned.mock.calls.length === 1)
    await Promise.resolve()

    expect(resolved).toBe(false)

    releaseRegistryWrite()
    await started

    expect(resolved).toBe(true)
  })

  it('records an async supervised-fallback direct child before reporting the sidecar as started', async () => {
    let releaseRegistryWrite!: () => void
    const registryWrite = new Promise<void>((resolve) => {
      releaseRegistryWrite = resolve
    })
    const h = await loadIsolatedRuntime({ spawnedRegistryWrite: registryWrite, supervisorMode: 'async-fallback' })
    vi.stubGlobal('fetch', async () => ({ status: 200 }))

    let resolved = false
    const started = h.runtime
      .start({ gguf: '/m/a.gguf', mmproj: '/m/a.mmproj', ...SPAWN_PROFILE }, 'mac')
      .then(() => {
        resolved = true
      })
    await emitListening(h, 0, 55902)
    await waitUntil(() => h.registry.recordSidecarSpawned.mock.calls.length === 1)
    await Promise.resolve()

    expect(h.registry.recordSidecarSpawned.mock.calls[0][0]).toBe('llama-server')
    expect(h.registry.recordSidecarSpawned.mock.calls[0][1]).toBe(h.procs[0])
    expect(resolved).toBe(false)

    releaseRegistryWrite()
    await started

    expect(resolved).toBe(true)
    expect(h.logger.auditLog).toHaveBeenCalledWith(
      'sidecar.unsupervised',
      expect.objectContaining({ name: 'llama-server', reason: 'wrapper-setup-failed' })
    )
  })
})

describe('supervised launch registry coverage', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('records both the wrapper and the real sidecar, and holds the start until that write lands', async () => {
    let releaseRegistryWrite!: () => void
    const registryWrite = new Promise<void>((resolve) => {
      releaseRegistryWrite = resolve
    })
    const h = await loadIsolatedRuntime({ spawnedRegistryWrite: registryWrite, supervisorMode: 'supervised' })
    vi.stubGlobal('fetch', async () => ({ status: 200 }))

    let resolved = false
    const started = h.runtime
      .start({ gguf: '/m/a.gguf', mmproj: '/m/a.mmproj', ...SPAWN_PROFILE }, 'mac')
      .then(() => {
        resolved = true
      })
    await emitListening(h, 0, 55903)
    await waitUntil(() => h.registry.recordSidecarSupervisedSpawned.mock.calls.length === 1)
    await Promise.resolve()

    const [name, wrapper, wrapperLaunch, sidecarLaunch] = h.registry.recordSidecarSupervisedSpawned.mock.calls[0]
    expect(name).toBe('llama-server')
    expect(wrapper).toBe(h.procs[0])
    expect(wrapperLaunch.executable).toBe('/helper/metis-mac-helper')
    expect(sidecarLaunch).toEqual({ executable: h.calls[0].path, args: h.calls[0].args })
    expect(h.registry.recordSidecarSpawned).not.toHaveBeenCalled()
    expect(resolved).toBe(false)

    releaseRegistryWrite()
    await started

    expect(resolved).toBe(true)
  })
})

describe('sticky CPU fallback — a Vulkan sidecar that crashes AFTER reaching running', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('pins the CPU build for the rest of the session instead of auto-restarting Vulkan into a crash loop', async () => {
    const h = await loadIsolatedRuntime()
    vi.stubGlobal('fetch', async () => ({ status: 200 }))
    const paths = { gguf: '/m/a.gguf', mmproj: '/m/a.mmproj', ...SPAWN_PROFILE }

    const p = h.runtime.start(paths, 'win')
    await h.waitForSpawn(0)
    expect(h.calls[0].path).toContain(join('win', 'vulkan', 'llama-server.exe'))
    await emitListening(h, 0, 55901)
    await p
    expect(h.runtime.isRunning()).toBe(true)

    // Vulkan initialized fine, served for a while, then died mid-inference — the older-Intel-iGPU failure
    // mode. 0xC0000005 (access violation) is what those drivers actually surface as the child's exit code.
    h.procs[0].emit('exit', 3221225477, null)
    await waitUntil(() => h.calls.length === 2)

    // FAILS before the fix: maybeAutoRestart() re-spawned resolveBinaryPath()'s FIRST candidate, so
    // calls[1] was the same Vulkan build — which crashes again, exhausts the restart budget, and strands
    // the session 'unavailable' without ever trying the bundled CPU build.
    expect(h.calls[1].path).toContain(join('win', 'cpu', 'llama-server.exe'))
    await emitListening(h, 1, 55902)
    await waitUntil(() => h.runtime.isRunning())
    expect(h.runtime.baseURL()).toBe('http://127.0.0.1:55902/v1')
    expect(h.logger.mainLog.warn).toHaveBeenCalledWith(
      expect.stringMatching(/pinning CPU sidecar/),
      expect.objectContaining({ code: 3221225477 })
    )
    h.runtime.stop()
  })

  it('leaves the Vulkan-first order intact when no Vulkan crash has happened this session', async () => {
    const h = await loadIsolatedRuntime()
    vi.stubGlobal('fetch', async () => ({ status: 200 }))
    const paths = { gguf: '/m/a.gguf', mmproj: '/m/a.mmproj', ...SPAWN_PROFILE }

    const p = h.runtime.start(paths, 'win')
    await emitListening(h, 0, 56001)
    await p
    // A model SWITCH is not a crash — the GPU build must still be preferred.
    const p2 = h.runtime.start({ gguf: '/m/b.gguf', mmproj: '/m/b.mmproj', ...SPAWN_PROFILE }, 'win')
    await waitUntil(() => h.calls.length === 2)
    expect(h.calls[1].path).toContain(join('win', 'vulkan', 'llama-server.exe'))
    await emitListening(h, 1, 56002)
    await p2
    h.runtime.stop()
  })

  it('scales idle stop down on constrained RAM hosts and invokes reclaim hook before spawning only on <=8 GB hosts', async () => {
    const GIB = 1024 ** 3
    const low = await loadIsolatedRuntime({ totalMemBytes: 4 * GIB })
    expect(low.runtime.localRuntimeIdleStopMs(4, 4 * GIB, 'win32')).toBe(2 * 60_000)
    expect(low.runtime.localRuntimeIdleStopMs(4, 8 * GIB, 'win32')).toBe(5 * 60_000)
    expect(low.runtime.localRuntimeIdleStopMs(10, 32 * GIB, 'darwin')).toBe(15 * 60_000)

    const order: string[] = []
    low.runtime.registerBeforeSidecarStartReclaimHook(async () => {
      order.push('reclaim')
      expect(low.calls.length).toBe(0)
    })
    try {
      vi.stubGlobal('fetch', async () => ({ status: 200 }))
      const paths = { gguf: '/m/a.gguf', mmproj: '/m/a.mmproj', ...SPAWN_PROFILE }
      const p = low.runtime.start(paths, 'mac')
      await emitListening(low, 0, 56003)
      await p
      expect(order).toEqual(['reclaim'])
      expect(low.runtime.isRunning()).toBe(true)
      low.runtime.stop()
    } finally {
      low.runtime.registerBeforeSidecarStartReclaimHook(null)
    }

    const roomy = await loadIsolatedRuntime({ totalMemBytes: 32 * GIB })
    const roomyHook = vi.fn(async () => undefined)
    roomy.runtime.registerBeforeSidecarStartReclaimHook(roomyHook)
    try {
      vi.stubGlobal('fetch', async () => ({ status: 200 }))
      const paths = { gguf: '/m/a.gguf', mmproj: '/m/a.mmproj', ...SPAWN_PROFILE }
      const p = roomy.runtime.start(paths, 'mac')
      await emitListening(roomy, 0, 56004)
      await p
      expect(roomyHook).not.toHaveBeenCalled()
      roomy.runtime.stop()
    } finally {
      roomy.runtime.registerBeforeSidecarStartReclaimHook(null)
    }
  })
})
