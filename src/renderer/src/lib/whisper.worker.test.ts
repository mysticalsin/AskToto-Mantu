import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BUNDLE_REPAIR_MEETING } from '@shared/bundle-response'

const transformers = vi.hoisted(() => ({
  pipeline: vi.fn(),
  env: {
    allowRemoteModels: true,
    allowLocalModels: false,
    localModelPath: '',
    useBrowserCache: false,
    backends: { onnx: { wasm: { wasmPaths: 'https://cdn.example.invalid/ort/' } } }
  }
}))

vi.mock('@huggingface/transformers', () => transformers)

describe('Whisper worker bundled mode', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    transformers.env.allowRemoteModels = true
    transformers.env.allowLocalModels = false
    transformers.env.localModelPath = ''
    // Neutral/untouched starting value — the opposite of the bundled path's expected `false`, so those
    // tests actually prove the 'init' handler sets it rather than merely leaving a fixture default alone.
    transformers.env.useBrowserCache = true
    transformers.env.backends.onnx.wasm.wasmPaths = 'https://cdn.example.invalid/ort/'
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('makes one local attempt and never retries remotely when bundled assets fail to load', async () => {
    const worker = {
      navigator: {},
      postMessage: vi.fn(),
      onmessage: undefined as ((event: MessageEvent) => Promise<void>) | undefined
    }
    const fetchSpy = vi.fn()
    vi.stubGlobal('self', worker)
    vi.stubGlobal('fetch', fetchSpy)
    transformers.pipeline.mockRejectedValueOnce(new Error('missing local tokenizer'))

    await import('./whisper.worker')
    await worker.onmessage?.({ data: { type: 'init', quality: 'best', bundled: true } } as MessageEvent)

    expect(transformers.env.allowRemoteModels).toBe(false)
    expect(transformers.env.allowLocalModels).toBe(true)
    expect(transformers.env.localModelPath).toBe('asr-model://models')
    expect(transformers.env.backends.onnx.wasm.wasmPaths).toBe('asr-model://ort/')
    // Chromium's Cache Storage API only recognizes http(s) requests, so leaving the browser cache on for
    // the asr-model:// bundled path only produced dead "Request scheme 'asr-model' is unsupported" spam
    // on every load — the bundled path also gains nothing from it (every file is already local disk).
    expect(transformers.env.useBrowserCache).toBe(false)
    expect(transformers.pipeline).toHaveBeenCalledTimes(1)
    expect(transformers.pipeline).toHaveBeenCalledWith(
      'automatic-speech-recognition',
      'Xenova/whisper-base',
      expect.objectContaining({ dtype: 'q8', revision: 'main' })
    )
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(worker.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'error', message: BUNDLE_REPAIR_MEETING })
    )
  })

  it('ignores a remote-mode request in production and still initializes from bundled assets', async () => {
    const worker = {
      navigator: {},
      postMessage: vi.fn(),
      onmessage: undefined as ((event: MessageEvent) => Promise<void>) | undefined
    }
    vi.stubEnv('PROD', 'true')
    vi.stubGlobal('self', worker)
    transformers.pipeline.mockResolvedValueOnce({})

    await import('./whisper.worker')
    await worker.onmessage?.({ data: { type: 'init', quality: 'fast', bundled: false } } as MessageEvent)

    expect(transformers.env.allowRemoteModels).toBe(false)
    expect(transformers.env.allowLocalModels).toBe(true)
    expect(transformers.env.localModelPath).toBe('asr-model://models')
    expect(transformers.env.useBrowserCache).toBe(false)
    expect(transformers.pipeline).toHaveBeenCalledTimes(1)
    expect(transformers.pipeline).toHaveBeenCalledWith(
      'automatic-speech-recognition',
      'Xenova/whisper-base',
      expect.objectContaining({ dtype: 'q8', revision: 'main' })
    )
  })

  it('pins the decoder to the init language and never asks for translation', async () => {
    const worker = {
      navigator: {},
      postMessage: vi.fn(),
      onmessage: undefined as ((event: MessageEvent) => Promise<void>) | undefined
    }
    vi.stubGlobal('self', worker)
    const asrFn = vi.fn().mockResolvedValue({ text: 'olá, tudo bem' })
    transformers.pipeline.mockResolvedValueOnce(asrFn)

    await import('./whisper.worker')
    await worker.onmessage?.({
      data: { type: 'init', quality: 'fast', bundled: false, language: 'Portuguese' }
    } as MessageEvent)
    const audio = new Float32Array(16)
    await worker.onmessage?.({ data: { type: 'audio', audio, speaker: 'them' } } as MessageEvent)

    expect(asrFn).toHaveBeenCalledWith(
      audio,
      expect.objectContaining({ return_timestamps: false, language: 'portuguese', task: 'transcribe' })
    )
    expect(worker.postMessage).toHaveBeenCalledWith({
      type: 'text',
      text: 'olá, tudo bem',
      speaker: 'them',
      partial: false
    })
  })

  it("decodes with auto-detect (no language option) for 'auto' and for names Whisper does not know", async () => {
    const worker = {
      navigator: {},
      postMessage: vi.fn(),
      onmessage: undefined as ((event: MessageEvent) => Promise<void>) | undefined
    }
    vi.stubGlobal('self', worker)
    const asrFn = vi.fn().mockResolvedValue({ text: 'hello' })
    transformers.pipeline.mockResolvedValueOnce(asrFn)

    await import('./whisper.worker')
    // An unknown value (stale setting, managed-config garbage) must degrade to auto-detect, not throw
    // mid-meeting inside transformers.js.
    await worker.onmessage?.({
      data: { type: 'init', quality: 'fast', bundled: false, language: 'Klingon' }
    } as MessageEvent)
    await worker.onmessage?.({ data: { type: 'audio', audio: new Float32Array(16), speaker: 'you' } } as MessageEvent)

    expect(asrFn).toHaveBeenCalledTimes(1)
    expect(asrFn.mock.calls[0][1]).toEqual({ return_timestamps: false })
  })

  it('updates the language on a warm worker: a later init re-pins decoding without reloading the model', async () => {
    const worker = {
      navigator: {},
      postMessage: vi.fn(),
      onmessage: undefined as ((event: MessageEvent) => Promise<void>) | undefined
    }
    vi.stubGlobal('self', worker)
    const asrFn = vi.fn().mockResolvedValue({ text: 'x' })
    transformers.pipeline.mockResolvedValueOnce(asrFn)

    await import('./whisper.worker')
    // Prewarm-style init carries no language…
    await worker.onmessage?.({ data: { type: 'init', quality: 'fast', bundled: false } } as MessageEvent)
    // …then the session init on the already-loaded worker carries the user's spoken language. The model
    // must NOT reload (single pipeline call) but the next decode must be pinned.
    await worker.onmessage?.({
      data: { type: 'init', quality: 'fast', bundled: false, language: 'Portuguese' }
    } as MessageEvent)
    await worker.onmessage?.({ data: { type: 'audio', audio: new Float32Array(16), speaker: 'you' } } as MessageEvent)

    expect(transformers.pipeline).toHaveBeenCalledTimes(1)
    expect(asrFn.mock.calls[0][1]).toEqual(expect.objectContaining({ language: 'portuguese', task: 'transcribe' }))
  })

  it('an explicit settings language pins EVERY window — the old un-pinned probe cadence is retired', async () => {
    // Design change (2026-08-05, direct probe): transformers.js's whisper decodes an un-pinned call as
    // ENGLISH — it never actually auto-detects — so the old "probe without the pin every 4th window"
    // cadence just fed English junk into followLanguage() for an explicit user language. Mirrors
    // whisper-import.ts's identical fix (see its "explicit settings language pins EVERY window" test).
    const worker = {
      navigator: {},
      postMessage: vi.fn(),
      onmessage: undefined as ((event: MessageEvent) => Promise<void>) | undefined
    }
    vi.stubGlobal('self', worker)
    const asrFn = vi.fn().mockResolvedValue({ text: 'hmm hmm okay' })
    transformers.pipeline.mockResolvedValueOnce(asrFn)

    await import('./whisper.worker')
    await worker.onmessage?.({
      data: { type: 'init', quality: 'fast', bundled: false, language: 'Portuguese' }
    } as MessageEvent)
    for (let i = 0; i < 5; i++) {
      await worker.onmessage?.({ data: { type: 'audio', audio: new Float32Array(16), speaker: 'you' } } as MessageEvent)
    }

    const langs = asrFn.mock.calls.map((c) => c[1].language)
    expect(langs).toEqual(Array(5).fill('portuguese'))
  })

  it('an explicit settings language is never overridden by text-shaped switch signals', async () => {
    const worker = {
      navigator: {},
      postMessage: vi.fn(),
      onmessage: undefined as ((event: MessageEvent) => Promise<void>) | undefined
    }
    vi.stubGlobal('self', worker)
    const en = 'so we are going to talk about the budget and the plan for the team'
    // Even English-looking decoded text (which a pinned decode of genuinely-switched speech can produce)
    // must not move an explicit pin — the user said Portuguese; honoring that beats guessing. There is no
    // more un-pinned probe window to surface a real switch either: an explicit pin is now for the user
    // (via Settings) to change, not the follow machine.
    const asrFn = vi.fn().mockResolvedValue({ text: en })
    transformers.pipeline.mockResolvedValueOnce(asrFn)

    await import('./whisper.worker')
    await worker.onmessage?.({
      data: { type: 'init', quality: 'fast', bundled: false, language: 'Portuguese' }
    } as MessageEvent)
    for (let i = 0; i < 6; i++) {
      await worker.onmessage?.({
        data: { type: 'audio', audio: new Float32Array(16), speaker: 'them' }
      } as MessageEvent)
    }

    const langs = asrFn.mock.calls.map((c) => c[1].language)
    expect(langs).toEqual(Array(6).fill('portuguese'))
  })

  it("converges onto the conversation's language in 'auto' mode after two confident detections", async () => {
    const worker = {
      navigator: {},
      postMessage: vi.fn(),
      onmessage: undefined as ((event: MessageEvent) => Promise<void>) | undefined
    }
    vi.stubGlobal('self', worker)
    const pt = 'a gente vai ver isso com você, não é, para o contrato'
    const asrFn = vi.fn().mockResolvedValue({ text: pt })
    transformers.pipeline.mockResolvedValueOnce(asrFn)

    await import('./whisper.worker')
    await worker.onmessage?.({
      data: { type: 'init', quality: 'fast', bundled: false, language: 'auto' }
    } as MessageEvent)
    for (let i = 0; i < 3; i++) {
      await worker.onmessage?.({ data: { type: 'audio', audio: new Float32Array(16), speaker: 'you' } } as MessageEvent)
    }

    const langs = asrFn.mock.calls.map((c) => c[1].language)
    // Windows 1-2 decode auto (gathering evidence); window 3 decodes pinned to the converged language.
    expect(langs).toEqual([undefined, undefined, 'portuguese'])
  })

  it('resets the follow machine when a live init changes the language mid-session', async () => {
    const worker = {
      navigator: {},
      postMessage: vi.fn(),
      onmessage: undefined as ((event: MessageEvent) => Promise<void>) | undefined
    }
    vi.stubGlobal('self', worker)
    const pt = 'a gente vai ver isso com você, não é, para o contrato'
    const asrFn = vi.fn().mockResolvedValue({ text: pt })
    transformers.pipeline.mockResolvedValueOnce(asrFn)

    await import('./whisper.worker')
    await worker.onmessage?.({
      data: { type: 'init', quality: 'fast', bundled: false, language: 'auto' }
    } as MessageEvent)
    await worker.onmessage?.({ data: { type: 'audio', audio: new Float32Array(16), speaker: 'you' } } as MessageEvent)
    await worker.onmessage?.({ data: { type: 'audio', audio: new Float32Array(16), speaker: 'you' } } as MessageEvent)
    // Converged onto Portuguese; the user now flips Settings to French mid-meeting (warm re-init).
    await worker.onmessage?.({
      data: { type: 'init', quality: 'fast', bundled: false, language: 'French' }
    } as MessageEvent)
    await worker.onmessage?.({ data: { type: 'audio', audio: new Float32Array(16), speaker: 'you' } } as MessageEvent)

    expect(transformers.pipeline).toHaveBeenCalledTimes(1) // warm re-init never reloads the model
    const langs = asrFn.mock.calls.map((c) => c[1].language)
    expect(langs[2]).toBe('french') // window counter reset too: first post-change window is pinned, not a probe
  })

  it("never leaks the previous session's converged language into a new session (resetFollow)", async () => {
    const worker = {
      navigator: {},
      postMessage: vi.fn(),
      onmessage: undefined as ((event: MessageEvent) => Promise<void>) | undefined
    }
    vi.stubGlobal('self', worker)
    const pt = 'a gente vai ver isso com você, não é, para o contrato'
    const asrFn = vi.fn().mockResolvedValue({ text: pt })
    transformers.pipeline.mockResolvedValueOnce(asrFn)

    await import('./whisper.worker')
    // Session 1 ('auto'): converges onto Portuguese. Sessions send resetFollow, like listen.ts's start().
    await worker.onmessage?.({
      data: { type: 'init', quality: 'fast', bundled: false, language: 'auto', resetFollow: true }
    } as MessageEvent)
    for (let i = 0; i < 3; i++) {
      await worker.onmessage?.({ data: { type: 'audio', audio: new Float32Array(16), speaker: 'you' } } as MessageEvent)
    }
    expect(asrFn.mock.calls[2][1].language).toBe('portuguese') // session 1 converged

    // Session 2 starts with the SAME 'auto' value on the still-warm worker (the default case — user
    // never touched Settings between meetings). Without the resetFollow hard reset this window would
    // decode pinned to Portuguese — the exact cross-session leak the 4-agent review demonstrated.
    await worker.onmessage?.({
      data: { type: 'init', quality: 'fast', bundled: false, language: 'auto', resetFollow: true }
    } as MessageEvent)
    await worker.onmessage?.({ data: { type: 'audio', audio: new Float32Array(16), speaker: 'you' } } as MessageEvent)

    expect(transformers.pipeline).toHaveBeenCalledTimes(1) // still the same warm model
    expect(asrFn.mock.calls[3][1].language).toBeUndefined() // fresh session decodes auto, no inherited pin
  })

  it("abandons an unconfirmed switch after its patience budget in 'auto' mode instead of probing forever", async () => {
    // The switchRun/PROBE_PATIENCE escape hatch is now reachable ONLY in 'auto' mode with no external pin
    // yet (an explicit language never builds a switchRun at all — see the two tests above), so this drives
    // the same scenario the retired explicit-language test used to, but through the still-alive path.
    const worker = {
      navigator: {},
      postMessage: vi.fn(),
      onmessage: undefined as ((event: MessageEvent) => Promise<void>) | undefined
    }
    vi.stubGlobal('self', worker)
    const pt = 'a gente vai ver isso com você, não é, para o contrato'
    const es = 'entonces vamos a ver esto con usted, pero no es para hoy'
    const de = 'wir haben das nicht mit der neuen Version gemacht, aber das ist gut'
    const fr = "alors nous allons voir ça avec vous, mais pas pour aujourd'hui"
    const noise = 'hmm hmm okay' // no confident language signal — required so the run dies from AGE
    // alone (PROBE_PATIENCE), not from a lucky re-confirmation of the pin.
    const asrFn = vi.fn()
    // Windows 1-2 converge auto onto Portuguese (windows 1-2 decode un-pinned while gathering evidence).
    // Window 3 decodes pinned and starts a switch suspicion (Spanish); windows 4-5 ALTERNATE the candidate
    // (German, French) — no candidate ever confirms — then windows 6-7 carry no signal at all, so the run
    // ages out at PROBE_PATIENCE and window 7 decodes pinned to Portuguese again.
    for (const text of [pt, pt, es, de, fr, noise, noise]) asrFn.mockResolvedValueOnce({ text })
    transformers.pipeline.mockResolvedValueOnce(asrFn)

    await import('./whisper.worker')
    await worker.onmessage?.({
      data: { type: 'init', quality: 'fast', bundled: false, language: 'auto' }
    } as MessageEvent)
    for (let i = 0; i < 7; i++) {
      await worker.onmessage?.({
        data: { type: 'audio', audio: new Float32Array(16), speaker: 'them' }
      } as MessageEvent)
    }

    const langs = asrFn.mock.calls.map((c) => c[1].language)
    expect(langs[2]).toBe('portuguese') // converged and pinned before the switch attempt began
    expect(langs[6]).toBe('portuguese') // back to the pin — the unconfirmed switch aged out, not re-confirmed
  })

  // ── External pin ('pinLanguage' message from listen.ts's main-thread Parakeet probe) ──────────────────
  it("pins immediately on a 'pinLanguage' message while in 'auto' mode, with no convergence wait", async () => {
    const worker = {
      navigator: {},
      postMessage: vi.fn(),
      onmessage: undefined as ((event: MessageEvent) => Promise<void>) | undefined
    }
    vi.stubGlobal('self', worker)
    const asrFn = vi.fn().mockResolvedValue({ text: 'hmm hmm okay' }) // no text-side signal at all
    transformers.pipeline.mockResolvedValueOnce(asrFn)

    await import('./whisper.worker')
    await worker.onmessage?.({
      data: { type: 'init', quality: 'fast', bundled: false, language: 'auto' }
    } as MessageEvent)
    await worker.onmessage?.({ data: { type: 'pinLanguage', language: 'French' } } as MessageEvent)
    await worker.onmessage?.({ data: { type: 'audio', audio: new Float32Array(16), speaker: 'you' } } as MessageEvent)

    expect(asrFn.mock.calls[0][1]).toEqual(expect.objectContaining({ language: 'french', task: 'transcribe' }))
  })

  it('never un-pins once externally pinned, even under hostile text-shaped switch signals', async () => {
    const worker = {
      navigator: {},
      postMessage: vi.fn(),
      onmessage: undefined as ((event: MessageEvent) => Promise<void>) | undefined
    }
    vi.stubGlobal('self', worker)
    const en = 'so we are going to talk about the budget and the plan for the team' // English-shaped junk
    const asrFn = vi.fn().mockResolvedValue({ text: en })
    transformers.pipeline.mockResolvedValueOnce(asrFn)

    await import('./whisper.worker')
    await worker.onmessage?.({
      data: { type: 'init', quality: 'fast', bundled: false, language: 'auto' }
    } as MessageEvent)
    await worker.onmessage?.({ data: { type: 'pinLanguage', language: 'French' } } as MessageEvent)
    for (let i = 0; i < 9; i++) {
      await worker.onmessage?.({
        data: { type: 'audio', audio: new Float32Array(16), speaker: 'them' }
      } as MessageEvent)
    }

    // No un-pinned (undefined) window anywhere, including at what would have been the old periodic-probe
    // cadence (every 4th window) — an external pin is authoritative until another 'pinLanguage' replaces it.
    const langs = asrFn.mock.calls.map((c) => c[1].language)
    expect(langs).toEqual(Array(9).fill('french'))
  })

  it("a later 'pinLanguage' message re-pins to a genuine confirmed switch", async () => {
    const worker = {
      navigator: {},
      postMessage: vi.fn(),
      onmessage: undefined as ((event: MessageEvent) => Promise<void>) | undefined
    }
    vi.stubGlobal('self', worker)
    const asrFn = vi.fn().mockResolvedValue({ text: 'hmm hmm okay' })
    transformers.pipeline.mockResolvedValueOnce(asrFn)

    await import('./whisper.worker')
    await worker.onmessage?.({
      data: { type: 'init', quality: 'fast', bundled: false, language: 'auto' }
    } as MessageEvent)
    await worker.onmessage?.({ data: { type: 'pinLanguage', language: 'French' } } as MessageEvent)
    await worker.onmessage?.({ data: { type: 'audio', audio: new Float32Array(16), speaker: 'you' } } as MessageEvent)
    // listen.ts's own reprobe (Parakeet, main-side) confirmed a genuine switch — re-pin to English.
    await worker.onmessage?.({ data: { type: 'pinLanguage', language: 'English' } } as MessageEvent)
    await worker.onmessage?.({ data: { type: 'audio', audio: new Float32Array(16), speaker: 'you' } } as MessageEvent)

    const langs = asrFn.mock.calls.map((c) => c[1].language)
    expect(langs).toEqual(['french', 'english'])
  })

  it("ignores a 'pinLanguage' message while an explicit user language is set", async () => {
    const worker = {
      navigator: {},
      postMessage: vi.fn(),
      onmessage: undefined as ((event: MessageEvent) => Promise<void>) | undefined
    }
    vi.stubGlobal('self', worker)
    const asrFn = vi.fn().mockResolvedValue({ text: 'hmm hmm okay' })
    transformers.pipeline.mockResolvedValueOnce(asrFn)

    await import('./whisper.worker')
    await worker.onmessage?.({
      data: { type: 'init', quality: 'fast', bundled: false, language: 'Portuguese' }
    } as MessageEvent)
    // A stray/late probe result must never override the user's explicit setting.
    await worker.onmessage?.({ data: { type: 'pinLanguage', language: 'French' } } as MessageEvent)
    await worker.onmessage?.({ data: { type: 'audio', audio: new Float32Array(16), speaker: 'you' } } as MessageEvent)

    expect(asrFn.mock.calls[0][1].language).toBe('portuguese')
  })

  it("a fresh session (resetFollow) clears a previous session's external pin", async () => {
    const worker = {
      navigator: {},
      postMessage: vi.fn(),
      onmessage: undefined as ((event: MessageEvent) => Promise<void>) | undefined
    }
    vi.stubGlobal('self', worker)
    const asrFn = vi.fn().mockResolvedValue({ text: 'hmm hmm okay' })
    transformers.pipeline.mockResolvedValueOnce(asrFn)

    await import('./whisper.worker')
    await worker.onmessage?.({
      data: { type: 'init', quality: 'fast', bundled: false, language: 'auto', resetFollow: true }
    } as MessageEvent)
    await worker.onmessage?.({ data: { type: 'pinLanguage', language: 'French' } } as MessageEvent)
    await worker.onmessage?.({ data: { type: 'audio', audio: new Float32Array(16), speaker: 'you' } } as MessageEvent)
    expect(asrFn.mock.calls[0][1].language).toBe('french') // session 1 externally pinned

    // Session 2 starts 'auto' on the same warm worker, same as the cross-session leak test above — without
    // resetFollow clearing probePinned this window would stay wrongly pinned to French.
    await worker.onmessage?.({
      data: { type: 'init', quality: 'fast', bundled: false, language: 'auto', resetFollow: true }
    } as MessageEvent)
    await worker.onmessage?.({ data: { type: 'audio', audio: new Float32Array(16), speaker: 'you' } } as MessageEvent)

    expect(asrFn.mock.calls[1][1].language).toBeUndefined()
  })

  it('only enables the browser cache for the dev-only remote fallback (never the bundled path)', async () => {
    const worker = {
      navigator: {},
      postMessage: vi.fn(),
      onmessage: undefined as ((event: MessageEvent) => Promise<void>) | undefined
    }
    // Deliberately does NOT stub PROD: vi.stubEnv writes a non-empty string, and even 'false' is truthy
    // in the `production || ...` check inside shouldUseBundledAsr, so the only way to actually exercise
    // its "not production" branch is to leave import.meta.env.PROD at Vitest's own (falsy) test default —
    // same as the sibling "makes one local attempt…" test above, which also never touches PROD.
    vi.stubGlobal('self', worker)
    transformers.pipeline.mockResolvedValueOnce({})

    await import('./whisper.worker')
    await worker.onmessage?.({ data: { type: 'init', quality: 'fast', bundled: false } } as MessageEvent)

    expect(transformers.env.allowRemoteModels).toBe(true)
    expect(transformers.env.allowLocalModels).toBe(false)
    expect(transformers.env.useBrowserCache).toBe(true)
  })
})

describe('Whisper worker holds the opening window until the language probe lands', () => {
  type Worker = {
    navigator: object
    postMessage: ReturnType<typeof vi.fn>
    onmessage: ((event: MessageEvent) => Promise<void>) | undefined
  }
  async function boot(language = 'auto'): Promise<{ worker: Worker; asrFn: ReturnType<typeof vi.fn> }> {
    const worker: Worker = { navigator: {}, postMessage: vi.fn(), onmessage: undefined }
    vi.stubGlobal('self', worker)
    const asrFn = vi.fn().mockResolvedValue({ text: 'hmm hmm okay' })
    transformers.pipeline.mockResolvedValueOnce(asrFn)
    await import('./whisper.worker')
    await worker.onmessage?.({ data: { type: 'init', quality: 'fast', bundled: false, language } } as MessageEvent)
    return { worker, asrFn }
  }
  const audio = (extra: Record<string, unknown> = {}): MessageEvent =>
    ({ data: { type: 'audio', audio: new Float32Array(16), speaker: 'them', ...extra } }) as MessageEvent
  const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    transformers.env.allowRemoteModels = true
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('does not decode an un-pinned auto window as English while a probe is expected', async () => {
    const { worker, asrFn } = await boot()
    const decoded = worker.onmessage?.(audio({ holdForPin: 4000 }))
    await flush()
    expect(asrFn).not.toHaveBeenCalled()
    await worker.onmessage?.({ data: { type: 'pinLanguage', language: 'French', tentative: true } } as MessageEvent)
    await decoded
    expect(asrFn).toHaveBeenCalledTimes(1)
    expect(asrFn.mock.calls[0][1]).toEqual(expect.objectContaining({ language: 'french', task: 'transcribe' }))
    expect(worker.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'text', speaker: 'them' }))
  })

  it('a firm pin also releases the held window', async () => {
    const { worker, asrFn } = await boot()
    const decoded = worker.onmessage?.(audio({ holdForPin: 4000 }))
    await flush()
    await worker.onmessage?.({ data: { type: 'pinLanguage', language: 'Portuguese' } } as MessageEvent)
    await decoded
    expect(asrFn.mock.calls[0][1].language).toBe('portuguese')
  })

  it('gives up after the hold budget and decodes exactly as before', async () => {
    vi.useFakeTimers()
    const { worker, asrFn } = await boot()
    const decoded = worker.onmessage?.(audio({ holdForPin: 3000 }))
    await vi.advanceTimersByTimeAsync(2999)
    expect(asrFn).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2)
    await decoded
    expect(asrFn).toHaveBeenCalledTimes(1)
    expect(asrFn.mock.calls[0][1].language).toBeUndefined()
  })

  it('never holds without the flag, for an explicit language, or once pinned', async () => {
    const plain = await boot()
    await plain.worker.onmessage?.(audio())
    expect(plain.asrFn).toHaveBeenCalledTimes(1)

    vi.resetModules()
    const explicit = await boot('Portuguese')
    await explicit.worker.onmessage?.(audio({ holdForPin: 4000 }))
    expect(explicit.asrFn.mock.calls[0][1].language).toBe('portuguese')

    vi.resetModules()
    const pinned = await boot()
    await pinned.worker.onmessage?.({ data: { type: 'pinLanguage', language: 'Spanish' } } as MessageEvent)
    await pinned.worker.onmessage?.(audio({ holdForPin: 4000 }))
    expect(pinned.asrFn.mock.calls[0][1].language).toBe('spanish')
  })

  it('drops faint stock hallucinations when no vocabulary is primed and keeps a normal-level one', async () => {
    const { worker, asrFn } = await boot()
    asrFn.mockResolvedValueOnce({ text: 'Merci.' })
    await worker.onmessage?.({
      data: { type: 'audio', audio: new Float32Array(1600).fill(0.001), speaker: 'them' }
    } as MessageEvent)
    expect(worker.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'text', text: '', speaker: 'them' })
    )
    asrFn.mockResolvedValueOnce({ text: 'Thank you. Thank you.' })
    await worker.onmessage?.({
      data: { type: 'audio', audio: new Float32Array(1600).fill(0.001), speaker: 'you' }
    } as MessageEvent)
    expect(worker.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'text', text: '', speaker: 'you' })
    )
    asrFn.mockResolvedValueOnce({ text: 'Merci.' })
    await worker.onmessage?.({
      data: { type: 'audio', audio: new Float32Array(1600).fill(0.05), speaker: 'them' }
    } as MessageEvent)
    expect(worker.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'text', text: 'Merci.', speaker: 'them' })
    )
  })

  it('a later tentative language does not flap the decoder; a firm pin still replaces it', async () => {
    const { worker, asrFn } = await boot()
    await worker.onmessage?.({ data: { type: 'pinLanguage', language: 'Portuguese', tentative: true } } as MessageEvent)
    await worker.onmessage?.({ data: { type: 'pinLanguage', language: 'Galician', tentative: true } } as MessageEvent)
    await worker.onmessage?.(audio())
    expect(asrFn.mock.calls[0][1].language).toBe('portuguese')
    await worker.onmessage?.({ data: { type: 'pinLanguage', language: 'Spanish' } } as MessageEvent)
    await worker.onmessage?.(audio())
    expect(asrFn.mock.calls.at(-1)?.[1].language).toBe('spanish')
  })

  it('keeps a tentative language when a later probe is not clearly more confident', async () => {
    const { worker, asrFn } = await boot()
    await worker.onmessage?.({
      data: { type: 'pinLanguage', language: 'Portuguese', tentative: true, confidence: 0.55 }
    } as MessageEvent)
    await worker.onmessage?.({
      data: { type: 'pinLanguage', language: 'Galician', tentative: true, confidence: 0.7 }
    } as MessageEvent)
    await worker.onmessage?.(audio())
    expect(asrFn.mock.calls[0][1].language).toBe('portuguese')
    await worker.onmessage?.({
      data: { type: 'pinLanguage', language: 'Portuguese', tentative: true, confidence: 0.9 }
    } as MessageEvent)
    await worker.onmessage?.({
      data: { type: 'pinLanguage', language: 'French', tentative: true, confidence: 0.85 }
    } as MessageEvent)
    await worker.onmessage?.({
      data: { type: 'pinLanguage', language: 'Spanish', tentative: true, confidence: Number.NaN }
    } as MessageEvent)
    await worker.onmessage?.(audio())
    expect(asrFn.mock.calls.at(-1)?.[1].language).toBe('portuguese')
  })

  it('replaces a wrong tentative language when a later probe is clearly more confident', async () => {
    const { worker, asrFn } = await boot()
    await worker.onmessage?.({
      data: { type: 'pinLanguage', language: 'Galician', tentative: true, confidence: 0.55 }
    } as MessageEvent)
    await worker.onmessage?.({
      data: { type: 'pinLanguage', language: 'Portuguese', tentative: true, confidence: 0.9 }
    } as MessageEvent)
    await worker.onmessage?.(audio())
    expect(asrFn.mock.calls[0][1].language).toBe('portuguese')
    await worker.onmessage?.({ data: { type: 'pinLanguage', language: 'Spanish' } } as MessageEvent)
    await worker.onmessage?.(audio())
    expect(asrFn.mock.calls.at(-1)?.[1].language).toBe('spanish')
  })

  it('decodes a second window only after the first reply so rows stay in order', async () => {
    const { worker, asrFn } = await boot()
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    asrFn.mockReset()
    asrFn.mockImplementationOnce(() => gate.then(() => ({ text: 'alpha line' })))
    asrFn.mockImplementationOnce(async () => ({ text: 'beta line' }))
    const first = worker.onmessage?.(audio({ speaker: 'you' }))
    const second = worker.onmessage?.({
      data: { type: 'audio', audio: new Float32Array(16), speaker: 'them' }
    } as MessageEvent)
    await flush()
    expect(asrFn).toHaveBeenCalledTimes(1)
    release()
    await first
    await second
    const texts = worker.postMessage.mock.calls
      .map(([message]) => message as { type?: string; text?: string })
      .filter((message) => message.type === 'text')
      .map((message) => message.text)
    expect(texts).toEqual(['alpha line', 'beta line'])
  })

  it('pays the language-probe hold once, then decodes the next un-pinned window immediately', async () => {
    vi.useFakeTimers()
    const { worker, asrFn } = await boot()
    try {
      const first = worker.onmessage?.(audio({ holdForPin: 4000 }))
      await vi.advanceTimersByTimeAsync(4000)
      await first
      expect(asrFn).toHaveBeenCalledTimes(1)
      const second = worker.onmessage?.(audio({ holdForPin: 4000 }))
      await vi.advanceTimersByTimeAsync(50)
      expect(asrFn).toHaveBeenCalledTimes(2)
      await second
      await worker.onmessage?.({
        data: { type: 'init', quality: 'fast', bundled: false, language: 'auto', resetFollow: true }
      } as MessageEvent)
      const third = worker.onmessage?.(audio({ holdForPin: 4000 }))
      await vi.advanceTimersByTimeAsync(50)
      expect(asrFn).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(4000)
      await third
      expect(asrFn).toHaveBeenCalledTimes(3)
    } finally {
      await vi.advanceTimersByTimeAsync(10_000)
    }
  })

  it('a tentative pin steers every following window but a firm pin can still replace it', async () => {
    const { worker, asrFn } = await boot()
    await worker.onmessage?.({ data: { type: 'pinLanguage', language: 'French', tentative: true } } as MessageEvent)
    for (let i = 0; i < 9; i++) await worker.onmessage?.(audio())
    expect(asrFn.mock.calls.map((c) => c[1].language)).toEqual(Array(9).fill('french'))
    await worker.onmessage?.({ data: { type: 'pinLanguage', language: 'Spanish' } } as MessageEvent)
    await worker.onmessage?.(audio())
    expect(asrFn.mock.calls.at(-1)?.[1].language).toBe('spanish')
  })

  it('passes vocabulary via decoder_input_ids on pinned decodes and strips echoed prompt prefix', async () => {
    const worker: Worker = { navigator: {}, postMessage: vi.fn(), onmessage: undefined }
    vi.stubGlobal('self', worker)
    const asrFn = Object.assign(
      vi.fn().mockResolvedValue({ text: 'Métis, Mantu Bonjour Mantu.' }),
      {
        tokenizer: {
          model: { tokens_to_ids: new Map([['<|startofprev|>', 50361]]) },
          encode: () => [201, 202]
        },
        model: {
          generation_config: {
            decoder_start_token_id: 50258,
            no_timestamps_token_id: 50363,
            is_multilingual: true,
            lang_to_id: { '<|fr|>': 50265 },
            task_to_id: { transcribe: 50359 }
          }
        }
      }
    )
    transformers.pipeline.mockResolvedValueOnce(asrFn)
    await import('./whisper.worker')
    await worker.onmessage?.({
      data: { type: 'init', quality: 'fast', bundled: false, language: 'French', vocabulary: ['Métis', 'Mantu'] }
    } as MessageEvent)
    await worker.onmessage?.({
      data: { type: 'audio', audio: new Float32Array(160).fill(0.1), speaker: 'them' }
    } as MessageEvent)
    expect(asrFn.mock.calls[0][1]).toEqual({
      return_timestamps: false,
      decoder_input_ids: [50361, 201, 202, 50258, 50265, 50359, 50363]
    })
    expect(worker.postMessage).toHaveBeenCalledWith({
      type: 'text',
      text: 'Bonjour Mantu.',
      speaker: 'them',
      partial: false
    })
  })
})
