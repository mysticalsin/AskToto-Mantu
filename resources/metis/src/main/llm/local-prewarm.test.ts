/**
 * local-prewarm.test.ts — proves PLAN.md §4.4's pre-warm path (Rock 5): the local:prewarm payload schema
 * (shared/ipc.ts), the handler's settings gate (local-routing.ts's localPrewarmEligible), and the
 * start-ensure wiring the handler shares with a real ask (local.ts's ensureLocalRuntimeStarted). index.ts's
 * IPC handler itself has no test harness (no index.test.ts anywhere in this repo — see
 * local-routing.test.ts's doc comment for the same reasoning), so the "handler-gating" cases below compose
 * the handler's exact body from these exported, tested primitives rather than importing index.ts.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { DEFAULT_SETTINGS, LocalPrewarmPayloadSchema, type Settings } from '@shared/ipc'
import { buildPrewarmMessages } from './prewarm'

// ─── LocalPrewarmPayloadSchema (shared/ipc.ts) ─────────────────────────────────────────────────────────
describe('LocalPrewarmPayloadSchema', () => {
  it('accepts a realistic transcript-tail payload', () => {
    const r = LocalPrewarmPayloadSchema.safeParse({ text: 'THEM: what did the client say about pricing?' })
    expect(r.success).toBe(true)
  })

  it('accepts text right at the 24000-char cap', () => {
    const r = LocalPrewarmPayloadSchema.safeParse({ text: 'a'.repeat(24_000) })
    expect(r.success).toBe(true)
  })

  it('rejects text over the 24000-char cap (defense-in-depth against a compromised/malfunctioning renderer)', () => {
    const r = LocalPrewarmPayloadSchema.safeParse({ text: 'a'.repeat(24_001) })
    expect(r.success).toBe(false)
  })

  it('rejects an empty string', () => {
    expect(LocalPrewarmPayloadSchema.safeParse({ text: '' }).success).toBe(false)
  })

  it('rejects a missing text field', () => {
    expect(LocalPrewarmPayloadSchema.safeParse({}).success).toBe(false)
  })

  it('rejects a non-object payload (e.g. a compromised/malformed renderer message)', () => {
    expect(LocalPrewarmPayloadSchema.safeParse(null).success).toBe(false)
    expect(LocalPrewarmPayloadSchema.safeParse('hello').success).toBe(false)
    expect(LocalPrewarmPayloadSchema.safeParse(undefined).success).toBe(false)
  })

  it('rejects a wrong-typed text field', () => {
    expect(LocalPrewarmPayloadSchema.safeParse({ text: 12345 }).success).toBe(false)
  })
})

// ─── localPrewarmEligible (local-routing.ts) — the handler's settings gate ────────────────────────────
import { localPrewarmEligible, PREWARM_MIN_FREE_RAM_GB } from './local-routing'

const settingsFor = (overrides: Partial<Settings['localLlm']> = {}): Settings => ({
  ...DEFAULT_SETTINGS,
  localLlm: {
    enabled: true,
    modelId: 'qwen3.5-0.8b',
    useFor: { suggest: true, summary: true },
    fallback: true,
    ...overrides
  }
})

describe('localPrewarmEligible', () => {
  it('true when enabled and useFor.suggest is on, with no allowlist restriction', () => {
    expect(localPrewarmEligible(settingsFor(), null, true, 8)).toBe(true)
  })

  it('false when localLlm is disabled, regardless of useFor.suggest', () => {
    expect(localPrewarmEligible(settingsFor({ enabled: false }), null, true, 8)).toBe(false)
  })

  it('false when useFor.suggest is off and cloud is ready', () => {
    // Never spawn a sidecar for its standing RAM cost when a healthy cloud provider will serve the
    // next suggest and nothing else would route on-device.
    expect(
      localPrewarmEligible(
        settingsFor({ useFor: { suggest: false, summary: true } }),
        null,
        true,
        8
      )
    ).toBe(false)
  })

  // MQA-006 (docs/qa/BUG-LEDGER.md): with useFor defaulting OFF, a zero-API-key install never prewarmed,
  // so the fallback always hit a COLD ~730 MB model load and the user's first live suggestion timed out
  // against the 15s suggest budget. Prewarm now also engages when local is the likely server.
  describe('zero-API-key install — local is the likely server (MQA-006)', () => {
    const fallbackOnly = { useFor: { suggest: false, summary: false }, fallback: true }

    it('true when the fallback is armed and NO cloud provider is ready', () => {
      expect(localPrewarmEligible(settingsFor(fallbackOnly), null, false, 8)).toBe(true)
    })

    it('still false when a cloud provider IS ready', () => {
      // A healthy cloud provider means no sidecar when local is only the fallback.
      expect(localPrewarmEligible(settingsFor(fallbackOnly), null, true, 8)).toBe(false)
    })

    it('false when the fallback is disarmed, even with no cloud provider ready', () => {
      expect(
        localPrewarmEligible(settingsFor({ ...fallbackOnly, fallback: false }), null, false, 8)
      ).toBe(false)
    })

    it('still respects the org allowlist — data residency beats warm-start latency', () => {
      expect(localPrewarmEligible(settingsFor(fallbackOnly), ['anthropic'], false, 8)).toBe(false)
    })

    it('still requires the master Local AI switch', () => {
      expect(localPrewarmEligible(settingsFor({ ...fallbackOnly, enabled: false }), null, false, 8)).toBe(false)
    })
  })

  it('is independent of useFor.summary — only the suggest toggle gates prewarm', () => {
    expect(
      localPrewarmEligible(settingsFor({ useFor: { suggest: true, summary: false } }), null, true, 8)
    ).toBe(true)
  })

  // F6 hardening: the org allowlist gate.
  it('false when the org allowlist excludes "local", even though localLlm is fully enabled', () => {
    expect(localPrewarmEligible(settingsFor(), ['anthropic', 'openai'], true, 8)).toBe(false)
  })

  it('true when the org allowlist explicitly includes "local"', () => {
    expect(localPrewarmEligible(settingsFor(), ['anthropic', 'local'], true, 8)).toBe(true)
  })
})

// ─── ensureLocalRuntimeStarted (local.ts) — the handler's start-ensure wiring ──────────────────────────
const localRuntimeMock = vi.hoisted(() => ({
  isRunning: vi.fn(() => false),
  getState: vi.fn((): import('./local-runtime').RuntimeState => 'stopped'),
  getActiveModelKey: vi.fn((): string | null => null),
  start: vi.fn(async (_paths: { gguf?: string; mmproj?: string; vision?: boolean }) => {}),
  markActivity: vi.fn(),
  prewarm: vi.fn(),
  baseURL: vi.fn(() => 'http://127.0.0.1:54321/v1'),
  sessionKey: vi.fn(() => 'deadbeefsessionkeydeadbeefsessionkeydeadbeefsessionkeydeadbeef')
}))
vi.mock('./local-runtime', () => localRuntimeMock)

const localModelsMock = vi.hoisted(() => ({
  modelPaths: vi.fn((id: string) => ({
    dir: `/models/${id}`,
    gguf: `/models/${id}/model.gguf`,
    mmproj: `/models/${id}/mmproj.gguf`
  })),
  verifyIntegrity: vi.fn(async () => {})
}))
vi.mock('./local-models', () => localModelsMock)

vi.mock('./openai', () => ({ streamOpenAI: vi.fn(() => ({ abort: vi.fn() })) }))

import { ensureLocalRuntimeStarted } from './local'

beforeEach(() => {
  vi.clearAllMocks()
  localRuntimeMock.isRunning.mockReturnValue(false)
  localRuntimeMock.getState.mockReturnValue('stopped')
  localRuntimeMock.getActiveModelKey.mockReturnValue(null)
  localRuntimeMock.start.mockResolvedValue(undefined)
  localModelsMock.verifyIntegrity.mockResolvedValue(undefined)
})

describe('ensureLocalRuntimeStarted', () => {
  it('cold start (state stopped): verifies integrity BEFORE starting, then starts with the configured model’s manifest paths', async () => {
    const order: string[] = []
    localModelsMock.verifyIntegrity.mockImplementation(async () => {
      order.push('verify')
    })
    localRuntimeMock.start.mockImplementation(async () => {
      order.push('start')
    })
    await ensureLocalRuntimeStarted('qwen3.5-0.8b')
    expect(localModelsMock.verifyIntegrity).toHaveBeenCalledWith('qwen3.5-0.8b')
    expect(localModelsMock.modelPaths).toHaveBeenCalledWith('qwen3.5-0.8b')
    expect(localRuntimeMock.start).toHaveBeenCalledWith(
      expect.objectContaining({
        gguf: '/models/qwen3.5-0.8b/model.gguf',
        mmproj: '/models/qwen3.5-0.8b/mmproj.gguf'
      })
    )
    expect(localRuntimeMock.start.mock.calls.at(-1)?.[0]).not.toHaveProperty('vision')
    expect(order).toEqual(['verify', 'start'])
  })

  // F2 hardening: ensureLocalRuntimeStarted no longer early-returns on isRunning() — it ALWAYS delegates
  // to start(), which is now idempotent per-model (a no-op for the same model, a switch for a different
  // one). Skipping start() here would silently break a model switch requested while "running".
  it('F2: still calls start() (idempotently) when the runtime is already running — the no-op/switch decision belongs to start() now', async () => {
    localRuntimeMock.getState.mockReturnValue('running')
    await ensureLocalRuntimeStarted('qwen3.5-0.8b')
    expect(localRuntimeMock.start).toHaveBeenCalledWith(
      expect.objectContaining({
        gguf: '/models/qwen3.5-0.8b/model.gguf',
        mmproj: '/models/qwen3.5-0.8b/mmproj.gguf'
      })
    )
    expect(localRuntimeMock.start.mock.calls.at(-1)?.[0]).not.toHaveProperty('vision')
  })

  // F5 hardening: the integrity re-check only runs once per sidecar spawn (cold start), never on every
  // request against an already-running or already-starting sidecar SERVING THE SAME MODEL.
  it('F5: skips verifyIntegrity when already running the SAME model (a warm request)', async () => {
    localRuntimeMock.getState.mockReturnValue('running')
    localRuntimeMock.getActiveModelKey.mockReturnValue('/models/qwen3.5-0.8b/model.gguf')
    await ensureLocalRuntimeStarted('qwen3.5-0.8b')
    expect(localModelsMock.verifyIntegrity).not.toHaveBeenCalled()
  })

  it('F5: skips verifyIntegrity when already starting the SAME model', async () => {
    localRuntimeMock.getState.mockReturnValue('starting')
    localRuntimeMock.getActiveModelKey.mockReturnValue('/models/qwen3.5-0.8b/model.gguf')
    await ensureLocalRuntimeStarted('qwen3.5-0.8b')
    expect(localModelsMock.verifyIntegrity).not.toHaveBeenCalled()
    expect(localRuntimeMock.start).toHaveBeenCalled()
  })

  // G2 hardening: getState()==='stopped' alone only catches a cold start — a model SWITCH requested while
  // the runtime is already running/starting must ALSO re-verify, since it spawns a different, unverified
  // GGUF. getActiveModelKey() is what lets ensureLocalRuntimeStarted see that the requested model differs
  // from what's actually loaded, even though getState() stays 'running' throughout the switch.
  describe('G2: integrity re-verify on model switch', () => {
    it('switching models while RUNNING (active key differs from the requested model) re-verifies the NEW model even though state is not stopped', async () => {
      localRuntimeMock.getState.mockReturnValue('running')
      localRuntimeMock.getActiveModelKey.mockReturnValue('/models/stale-model/model.gguf')
      await ensureLocalRuntimeStarted('qwen3.5-0.8b')
      expect(localModelsMock.verifyIntegrity).toHaveBeenCalledWith('qwen3.5-0.8b')
    })

    it('re-requesting the model that is ALREADY the active/running one does NOT re-verify — no redundant re-hash on warm same-model requests', async () => {
      localRuntimeMock.getState.mockReturnValue('running')
      localRuntimeMock.getActiveModelKey.mockReturnValue('/models/qwen3.5-0.8b/model.gguf')
      await ensureLocalRuntimeStarted('qwen3.5-0.8b')
      expect(localModelsMock.verifyIntegrity).not.toHaveBeenCalled()
    })

    it('switching models while STARTING (active key differs) also re-verifies the newly requested model', async () => {
      localRuntimeMock.getState.mockReturnValue('starting')
      localRuntimeMock.getActiveModelKey.mockReturnValue('/models/stale-model/model.gguf')
      await ensureLocalRuntimeStarted('qwen3.5-0.8b')
      expect(localModelsMock.verifyIntegrity).toHaveBeenCalledWith('qwen3.5-0.8b')
    })
  })

  it('F5: a verifyIntegrity failure (corrupt file) propagates and start() is never called', async () => {
    localModelsMock.verifyIntegrity.mockRejectedValue(new Error('checksum mismatch'))
    await expect(ensureLocalRuntimeStarted('qwen3.5-0.8b')).rejects.toThrow('checksum mismatch')
    expect(localRuntimeMock.start).not.toHaveBeenCalled()
  })

  it('defers a speculative start when import pressure begins during integrity verification', async () => {
    let allowSpeculativeStart = true
    localModelsMock.verifyIntegrity.mockImplementation(async () => {
      allowSpeculativeStart = false
    })

    await ensureLocalRuntimeStarted('qwen3.5-0.8b', () => allowSpeculativeStart)

    expect(localModelsMock.verifyIntegrity).toHaveBeenCalledWith('qwen3.5-0.8b')
    expect(localRuntimeMock.start).not.toHaveBeenCalled()
  })

  it('propagates a start failure (the caller — index.ts’s handler — is what must swallow it)', async () => {
    localRuntimeMock.start.mockRejectedValue(new Error('llama-server binary missing'))
    await expect(ensureLocalRuntimeStarted('qwen3.5-0.8b')).rejects.toThrow('llama-server binary missing')
  })
})

// ─── The handler's full body, composed from the primitives above ──────────────────────────────────────
// Mirrors the LLAMA branch of index.ts's local:prewarm handler (assertMainWindow + zod parse are the only
// steps not reproduced here — assertMainWindow has its own IPC-sender-boundary test coverage via the
// existing import-decoder tests, and the zod parse is covered by the LocalPrewarmPayloadSchema suite
// above). Since the Apple fm-serve engine landed, the real handler routes through local.ts's
// engine-aware prewarmLocal(); the markActivity → ensure → prewarm sequence below is exactly its llama
// branch, and the engine dispatch itself (apple vs llama) is proven in local.engine.test.ts.
async function runPrewarmHandler(s: Settings, allowed: string[] | null, text: string): Promise<void> {
  // Pin free RAM: the default reads os.freemem(). Totos-Mac Quality failed the warm/allowlist
  // cases when the live machine sat under PREWARM_MIN_FREE_RAM_GB — that is MQA-270, not this gate.
  if (!localPrewarmEligible(s, allowed, true, 8)) return
  localRuntimeMock.markActivity()
  try {
    await ensureLocalRuntimeStarted(s.localLlm.modelId)
    localRuntimeMock.prewarm(buildPrewarmMessages(text, s))
  } catch {
    /* best-effort — the real handler catches + debug-logs; never throws to the renderer */
  }
}

describe('local:prewarm handler-gating (composed from the tested primitives above)', () => {
  it('disabled localLlm -> no prewarm call at all (not even markActivity)', async () => {
    await runPrewarmHandler(settingsFor({ enabled: false }), null, 'THEM: any transcript tail')
    expect(localRuntimeMock.markActivity).not.toHaveBeenCalled()
    expect(localRuntimeMock.prewarm).not.toHaveBeenCalled()
  })

  it('useFor.suggest off -> no prewarm call, even with localLlm enabled', async () => {
    await runPrewarmHandler(
      settingsFor({ useFor: { suggest: false, summary: true } }),
      null,
      'THEM: any transcript tail'
    )
    expect(localRuntimeMock.prewarm).not.toHaveBeenCalled()
  })

  // F6 hardening: the allowlist gate, end to end through the composed handler.
  it('org allowlist excludes "local" -> no prewarm call at all, even with localLlm fully enabled', async () => {
    await runPrewarmHandler(settingsFor(), ['anthropic'], 'THEM: any transcript tail')
    expect(localRuntimeMock.markActivity).not.toHaveBeenCalled()
    expect(localRuntimeMock.prewarm).not.toHaveBeenCalled()
  })

  it('enabled + suggest-on -> ensures the runtime is started for the CONFIGURED model, then prewarms with the EXACT live-suggest prefix (F4)', async () => {
    const s = settingsFor({ modelId: 'qwen3.5-0.8b' })
    const clippedTail = 'THEM: '.padEnd(5990, 'x') + ' — what should I say next?'
    await runPrewarmHandler(s, null, clippedTail)
    expect(localRuntimeMock.markActivity).toHaveBeenCalledOnce()
    expect(localModelsMock.modelPaths).toHaveBeenCalledWith('qwen3.5-0.8b')
    expect(localRuntimeMock.prewarm).toHaveBeenCalledWith(buildPrewarmMessages(clippedTail, s))
  })

  it('enabled + suggest-on + runtime already running -> still calls start() (F2 idempotency) and prewarms', async () => {
    localRuntimeMock.getState.mockReturnValue('running')
    const s = settingsFor()
    await runPrewarmHandler(s, null, 'THEM: hello')
    expect(localRuntimeMock.start).toHaveBeenCalled()
    expect(localRuntimeMock.prewarm).toHaveBeenCalledWith(buildPrewarmMessages('THEM: hello', s))
  })

  it('a start failure (missing binary/model) is swallowed — never throws, and prewarm is never called', async () => {
    localRuntimeMock.start.mockRejectedValue(new Error('llama-server binary missing'))
    await expect(runPrewarmHandler(settingsFor(), null, 'THEM: hello')).resolves.toBeUndefined()
    expect(localRuntimeMock.prewarm).not.toHaveBeenCalled()
  })

  it('a verifyIntegrity failure (cold start, corrupt file) is swallowed too — never throws, prewarm never called', async () => {
    localModelsMock.verifyIntegrity.mockRejectedValue(new Error('checksum mismatch'))
    await expect(runPrewarmHandler(settingsFor(), null, 'THEM: hello')).resolves.toBeUndefined()
    expect(localRuntimeMock.prewarm).not.toHaveBeenCalled()
  })
})

describe('MQA-270 (B8) — the free-RAM floor on unattended warms', () => {
  it('refuses to warm when free RAM is below the floor, whatever the toggles say', () => {
    // A 16 GB machine with 3 GB free used to commit up to ~5.6 GB from login onward for an ask that
    // might never come. Refusing costs one cold start on the next real ask — never correctness.
    expect(localPrewarmEligible(settingsFor(), null, true, 3.9)).toBe(false)
  })

  it('warms exactly at the floor', () => {
    expect(localPrewarmEligible(settingsFor(), null, true, 4)).toBe(true)
  })

  it('the default reads the LIVE machine — tests must always pin it', () => {
    // This file pins freeRamGB=8 on every call above, because the default parameter reads freemem() and
    // a squeezed CI runner would otherwise fail tests that have nothing to do with memory.
    expect(PREWARM_MIN_FREE_RAM_GB).toBe(4)
  })
})

describe('M2-0430 — the Stop-time summary warm', () => {
  it('the payload schema carries the whole meeting (up to the 80,000-char local summary cap) only for purpose summary', () => {
    expect(LocalPrewarmPayloadSchema.safeParse({ text: 'a'.repeat(80_000), purpose: 'summary' }).success).toBe(true)
    expect(LocalPrewarmPayloadSchema.safeParse({ text: 'a'.repeat(80_001), purpose: 'summary' }).success).toBe(false)
    expect(LocalPrewarmPayloadSchema.safeParse({ text: 'a'.repeat(24_001), purpose: 'suggest' }).success).toBe(false)
    expect(LocalPrewarmPayloadSchema.safeParse({ text: 'hi', purpose: 'vision' }).success).toBe(false)
  })

  it('is eligible whenever Local summaries serve the recap, even with a ready cloud provider and suggest off', () => {
    const s = settingsFor({ useFor: { suggest: false, summary: true }, fallback: false })
    expect(localPrewarmEligible(s, null, true, 8, 'summary')).toBe(true)
    // The suggest warm keeps its own gate for the same profile.
    expect(localPrewarmEligible(s, null, true, 8)).toBe(false)
  })

  it('still honours the org allowlist and the available-memory floor', () => {
    const s = settingsFor({ useFor: { suggest: false, summary: true } })
    expect(localPrewarmEligible(s, ['anthropic'], true, 8, 'summary')).toBe(false)
    expect(localPrewarmEligible(s, null, true, PREWARM_MIN_FREE_RAM_GB - 0.1, 'summary')).toBe(false)
  })
})
