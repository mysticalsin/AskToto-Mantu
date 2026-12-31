import { beforeEach, describe, expect, it, vi } from 'vitest'
import { transcriptStateKey } from '@shared/hash'
import { LAST_THEM_SLOT } from '@shared/session-context-request'
import { CAPTURE_DISPLAY_MISMATCH_NOTICE, SCREEN_CONTEXT_LOST_NOTICE } from '../../lib/ask-context'
import type { useAskController as UseAskController } from './useAskController'

const host = vi.hoisted(() => {
  type Slot = { value: unknown }
  type Effect = {
    fn: () => void | (() => void)
    deps: unknown[] | undefined
    prev: unknown[] | undefined
    clean?: () => void
  }
  const state: Slot[] = []
  const refs: Array<{ current: unknown }> = []
  const effects: Array<Effect | undefined> = []
  let slot = 0
  let dirty = false
  const useState = (init: unknown) => {
    const index = slot++
    if (!state[index]) state[index] = { value: typeof init === 'function' ? (init as () => unknown)() : init }
    const set = (next: unknown) => {
      const value = typeof next === 'function' ? (next as (prev: unknown) => unknown)(state[index]!.value) : next
      if (Object.is(value, state[index]!.value)) return
      state[index]!.value = value
      dirty = true
    }
    return [state[index]!.value, set] as const
  }
  const useRef = (init: unknown) => {
    const index = slot++
    if (!refs[index]) refs[index] = { current: init }
    return refs[index]!
  }
  const useEffect = (fn: () => void | (() => void), deps?: unknown[]) => {
    const index = slot++
    const prev = effects[index]
    effects[index] = { fn, deps, prev: prev?.prev, clean: prev?.clean }
  }
  const flush = () => {
    for (const effect of effects) {
      if (!effect) continue
      const changed =
        !effect.prev ||
        !effect.deps ||
        effect.deps.length !== effect.prev.length ||
        effect.deps.some((dep, index) => !Object.is(dep, effect.prev![index]))
      if (!changed) continue
      effect.clean?.()
      const clean = effect.fn()
      effect.clean = typeof clean === 'function' ? clean : undefined
      effect.prev = effect.deps ? [...effect.deps] : effect.deps
    }
  }
  const callbacks: Array<{ fn: unknown; deps: unknown[] | undefined }> = []
  let cbSlot = 0
  const useCallback = (fn: unknown, deps?: unknown[]) => {
    const index = cbSlot++
    const prev = callbacks[index]
    const same =
      prev && prev.deps && deps && prev.deps.length === deps.length && deps.every((d, i) => Object.is(d, prev.deps![i]))
    if (same) return prev.fn
    callbacks[index] = { fn, deps: deps ? [...deps] : deps }
    return fn
  }
  const render = <T>(run: () => T): T => {
    let api = undefined as T
    for (let pass = 0; pass < 6; pass += 1) {
      dirty = false
      slot = 0
      cbSlot = 0
      api = run()
      flush()
      if (!dirty) break
    }
    return api
  }
  const reset = (): void => {
    state.length = 0
    refs.length = 0
    effects.length = 0
    callbacks.length = 0
    slot = 0
    cbSlot = 0
    dirty = false
  }
  return { useState, useRef, useEffect, useCallback, render, reset }
})

vi.mock('react', () => ({
  useState: host.useState,
  useRef: host.useRef,
  useEffect: host.useEffect,
  useCallback: host.useCallback,
  useMemo: (fn: () => unknown) => fn(),
  startTransition: (fn: () => void) => fn()
}))

const voiceAskSeen = vi.hoisted(() => ({
  deps: null as { gates(): { expand(): void; blocked: boolean; providerReady(): boolean } } | null
}))

vi.mock('../../lib/use-conversation-bridge', () => ({
  useConversationBridge: () => undefined,
  useVoiceAsk: (d: { gates(): { expand(): void; blocked: boolean; providerReady(): boolean } }) => {
    voiceAskSeen.deps = d
  }
}))

vi.mock('../../lib/conversation-memory', () => ({
  useConversationMemory: () => ({ activeConversationId: null, newThread: () => undefined })
}))

const shadowSeen = vi.hoisted(() => ({ run: null as (() => string) | null }))
vi.mock('../../lib/use-intervention-wiring', () => ({
  useQuestionIntervention: () => () => undefined,
  useShadowPregeneration: (args: { runSpeculative: () => string }) => {
    shadowSeen.run = args.runSpeculative
  }
}))

import { useAskController } from './useAskController'

type Ask = {
  answer: Record<string, unknown> | null
  run: ReturnType<typeof vi.fn>
  fail: ReturnType<typeof vi.fn>
  retry: ReturnType<typeof vi.fn>
  deeper: ReturnType<typeof vi.fn>
  cancel: ReturnType<typeof vi.fn>
  clear: ReturnType<typeof vi.fn>
}

function answer(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: 'a1', text: 'done', streaming: false, error: null, prompt: 'question', ...over }
}

function askHandle(over: Partial<Ask> = {}): Ask {
  return {
    answer: null,
    run: vi.fn(() => 'run-1'),
    fail: vi.fn(() => 'fail-1'),
    retry: vi.fn(() => 'retry-1'),
    deeper: vi.fn(() => 'deep-1'),
    cancel: vi.fn(() => null),
    clear: vi.fn(),
    ...over
  }
}

function deps(over: Record<string, unknown> = {}) {
  const ask = (over.ask as Ask | undefined) ?? askHandle()
  const recap = (over.recap as Ask | undefined) ?? askHandle()
  const suggest = (over.suggest as Ask | undefined) ?? askHandle()
  const speculative = (over.speculative as Ask | undefined) ?? askHandle()
  const meetingSessionRef = (over.meetingSessionRef as { current: { epoch: number } } | undefined) ?? {
    current: { epoch: 1 }
  }
  const capturingRef = (over.capturingRef as { current: boolean } | undefined) ?? { current: false }
  const base = {
    ask,
    recap,
    suggest,
    speculative,
    listen: { lines: [], text: () => '', listening: false, paused: false },
    settings: { providerReady: true, visionAvailable: true, screenAsk: true } as Record<string, unknown> | null,
    patch: vi.fn(),
    auth: { status: { configured: true, enforced: false, signedIn: true } },
    input: '',
    setInput: vi.fn(),
    view: 'answer',
    setView: vi.fn(),
    setCollapsed: vi.fn(),
    minimized: false,
    unminimize: vi.fn(),
    mode: 'general',
    interventionGate: { isCurrent: () => true },
    onQuestionRef: { current: () => undefined },
    meetingStartRef: { current: 10 },
    meetingSessionRef,
    coach: { state: { status: 'off' } },
    setCaptureError: vi.fn(),
    setCapturing: vi.fn(),
    capturingRef,
    setScreenCapturedAt: vi.fn(),
    setFocusSignal: vi.fn(),
    openSettings: vi.fn(),
    setOperatorGateNotice: vi.fn()
  }
  return { ...base, ...over, ask, recap, suggest, speculative, meetingSessionRef, capturingRef }
}

function render(over: Record<string, unknown> = {}) {
  const input = deps(over)
  const api = host.render(() => useAskController(input as unknown as Parameters<typeof UseAskController>[0]))
  return { api, ...input }
}

beforeEach(() => {
  host.reset()
  const toto = {
    localPrewarm: vi.fn(),
    capture: vi.fn(async () => ({ image: 'img', capturedAt: 5 })),
    screenContext: vi.fn(async () => null),
    minimize: vi.fn(async () => undefined),
    setOverlayPinned: vi.fn(async () => undefined)
  }
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { addEventListener: vi.fn(), removeEventListener: vi.fn(), toto }
  })
})

describe('requireProvider', () => {
  it('passes a ready cloud provider without opening Settings', () => {
    const { api, openSettings } = render()
    expect(api.requireProvider()).toBe(true)
    expect(api.requireProvider('vision')).toBe(true)
    expect(openSettings).not.toHaveBeenCalled()
  })

  it('passes a local task toggle and the fallback net when no cloud provider is ready', () => {
    const vision = render({ settings: { localVisionReady: true } })
    expect(vision.api.requireProvider('vision')).toBe(true)
    expect(vision.openSettings).not.toHaveBeenCalled()
    const net = render({ settings: { localFallbackReady: true } })
    expect(net.api.requireProvider()).toBe(true)
    expect(net.openSettings).not.toHaveBeenCalled()
  })

  it('opens Settings with the org, endpoint, or sign-in notice and returns false', () => {
    const org = render({ settings: { provider: 'openai', allowedProviders: ['anthropic'] } })
    expect(org.api.requireProvider()).toBe(false)
    expect(org.openSettings).toHaveBeenCalledWith(
      'ai',
      'Your organization restricts which providers you can use. Switch to an approved provider here.'
    )
    const endpoint = render({ settings: { provider: 'custom', customBaseUrl: '  ' } })
    expect(endpoint.api.requireProvider()).toBe(false)
    expect(endpoint.openSettings.mock.calls[0][1]).toMatch(/No endpoint URL set/)
    const signedOut = render({ settings: { provider: 'openai' } })
    expect(signedOut.api.requireProvider('suggest')).toBe(false)
    expect(signedOut.openSettings).toHaveBeenCalledWith(
      'ai',
      'Connect an AI: sign in to an AI CLI or add an API key in Settings → AI.'
    )
  })
  it('says the organization allows no AI when the allow list is empty', () => {
    const none = render({ settings: { provider: 'openai', allowedProviders: [] } })
    expect(none.api.requireProvider()).toBe(false)
    expect(none.openSettings.mock.calls[0][1]).toBe('Your organization allows no AI. Ask your IT team.')
  })
})

describe('askScreen', () => {
  it('mounts the lazy answer view before capture and forwards redaction', async () => {
    const { api, ask, setView, setCollapsed, setCaptureError, setCapturing, capturingRef } = render()
    const order: string[] = []
    setView.mockImplementation(() => order.push('view'))
    setCollapsed.mockImplementation(() => order.push('collapsed'))
    setCaptureError.mockImplementation(() => order.push('error'))
    setCapturing.mockImplementation((value: boolean) => order.push(value ? 'capturing' : 'done'))
    const id = await api.askScreen('Look here', { redactPrompt: true, record: 'Look here' })
    expect(order).toEqual(['view', 'collapsed', 'error', 'capturing', 'done'])
    expect(setView).toHaveBeenCalledWith('answer')
    expect(capturingRef.current).toBe(false)
    expect(id).toBe('run-1')
    expect(ask.run).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'vision', prompt: 'Look here', redactPrompt: true })
    )
    expect(api.pendingUserRef.current).toEqual({ id: 'run-1', q: 'Look here' })
  })

  it('returns null before any capture when screenAsk is off without a ready provider, or when a capture is already in flight', async () => {
    const blocked = render({ settings: { screenAsk: false } })
    await expect(blocked.api.askScreen('Look')).resolves.toBeNull()
    expect(window.toto.capture).not.toHaveBeenCalled()
    expect(blocked.setCapturing).not.toHaveBeenCalled()
    const busy = render()
    busy.capturingRef.current = true
    await expect(busy.api.askScreen('Look')).resolves.toBeNull()
    expect(window.toto.capture).not.toHaveBeenCalled()
  })

  it('takes no screen while screen access is off, and says so on the answer page, with a ready provider too', async () => {
    const off = render({
      settings: { providerReady: true, visionAvailable: true, screenAsk: false, backgroundScreenContext: true }
    })
    window.toto.screenContext = vi.fn(async () => ({ capturedAt: 4 }))
    await off.api.capture()
    expect(window.toto.capture).not.toHaveBeenCalled()
    expect(window.toto.screenContext).not.toHaveBeenCalled()
    expect(off.ask.run).not.toHaveBeenCalled()
    expect(off.setView).toHaveBeenCalledWith('answer')
    expect(off.setCollapsed).toHaveBeenCalledWith(false)
    expect(off.setCaptureError).toHaveBeenLastCalledWith(
      'Screen access is off, so Métis did not look at your screen. Turn it on in Settings, Privacy.'
    )
    const byOrg = render({ settings: { providerReady: true, screenAsk: false, managedKeys: ['screenAsk'] } })
    await byOrg.api.capture()
    byOrg.api.submit() // Enter on the empty box
    expect(window.toto.capture).not.toHaveBeenCalled()
    expect(byOrg.ask.run).not.toHaveBeenCalled()
    expect(byOrg.setCaptureError.mock.calls.map((call) => call[0]).filter(Boolean)).toEqual([
      'Your organization turned screen access off, so Métis did not look at your screen.',
      'Your organization turned screen access off, so Métis did not look at your screen.'
    ])
  })

  it('captures for on-device OCR when screenAsk is enabled even with no configured LLM provider', async () => {
    const ocrOnly = render({ settings: {} })
    await expect(ocrOnly.api.askScreen('Help me with what is on my screen.')).resolves.toBe('run-1')
    expect(window.toto.capture).toHaveBeenCalledTimes(1)
    expect(ocrOnly.openSettings).not.toHaveBeenCalled()
    expect(ocrOnly.ask.run).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'vision', image: 'img', prompt: 'Help me with what is on my screen.' })
    )
  })

  it('refreshes askScreen and capture closures when screenAsk toggles off on a mounted controller', async () => {
    let liveSettings: Record<string, unknown> = { screenAsk: true, providerReady: false }
    const openSettings = vi.fn()
    const ask = askHandle()
    const suggest = askHandle()
    const speculative = askHandle()
    const listen = { lines: [], text: () => '', listening: false, paused: false }
    const meetingSessionRef = { current: { epoch: 1 } }
    const mount = () =>
      host.render(() =>
        useAskController({
          ask: ask as never,
          recap: askHandle() as never,
          suggest: suggest as never,
          speculative: speculative as never,
          listen: listen as never,
          settings: liveSettings as never,
          patch: vi.fn(),
          auth: { status: { state: 'ready', configured: false } } as never,
          input: '',
          setInput: vi.fn(),
          view: 'answer',
          setView: vi.fn(),
          setCollapsed: vi.fn(),
          minimized: false,
          unminimize: vi.fn(),
          revealForVoiceAsk: vi.fn(),
          mode: 'general',
          interventionGate: { isCurrent: () => true } as never,
          onQuestionRef: { current: () => undefined } as never,
          meetingStartRef: { current: 0 },
          meetingSessionRef: meetingSessionRef as never,
          coach: { state: { status: 'off' } } as never,
          setCaptureError: vi.fn(),
          setCapturing: vi.fn(),
          capturingRef: { current: false },
          setScreenCapturedAt: vi.fn(),
          setFocusSignal: vi.fn(),
          openSettings,
          setOperatorGateNotice: vi.fn()
        })
      )
    const first = mount()
    await expect(first.capture()).resolves.toBeUndefined()
    expect(window.toto.capture).toHaveBeenCalledTimes(1)
    ;(window.toto.capture as ReturnType<typeof vi.fn>).mockClear()

    liveSettings = { screenAsk: false, providerReady: false }
    const second = mount()
    await second.capture()
    expect(window.toto.capture).not.toHaveBeenCalled()

    liveSettings = { screenAsk: false, providerReady: true }
    const third = mount()
    await third.capture()
    expect(window.toto.capture).not.toHaveBeenCalled()
    expect(openSettings).not.toHaveBeenCalledWith('privacy', expect.anything())
  })

  it('drops a capture that finishes after the meeting epoch changes', async () => {
    const { api, ask, meetingSessionRef } = render()
    let release: (shot: { image: string; capturedAt: number }) => void = () => undefined
    window.toto.capture = vi.fn(
      () =>
        new Promise((resolve) => {
          release = resolve
        })
    )
    const pending = api.askScreen('Look')
    meetingSessionRef.current = { epoch: 2 }
    release({ image: 'img', capturedAt: 5 })
    await expect(pending).resolves.toBeNull()
    expect(ask.run).not.toHaveBeenCalled()
  })

  it('uses the screen-text cache when the cloud provider is not the reader', async () => {
    const hit = render({
      settings: { providerReady: false, localFallbackReady: true, backgroundScreenContext: true }
    })
    window.toto.screenContext = vi.fn(async () => ({ capturedAt: 4 }))
    await hit.api.askScreen('Look')
    expect(window.toto.capture).not.toHaveBeenCalled()
    expect(hit.ask.run).toHaveBeenCalledWith(expect.objectContaining({ mode: 'answer', wantsScreenContext: true }))
  })

  it('uses a fresh screen description and falls through when that description is empty', async () => {
    const hit = render({ settings: { providerReady: true, backgroundScreenContext: true } })
    window.toto.screenContext = vi.fn(async () => ({ capturedAt: 9 }))
    await hit.api.askScreen('Look', { redactPrompt: true })
    expect(window.toto.capture).not.toHaveBeenCalled()
    expect(hit.ask.run).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'answer', wantsScreenContext: true, redactPrompt: true })
    )
    const miss = render({ settings: { providerReady: true, backgroundScreenContext: true } })
    window.toto.screenContext = vi.fn(async () => null)
    await miss.api.askScreen('Look')
    expect(window.toto.capture).toHaveBeenCalled()
    expect(miss.ask.run).toHaveBeenCalledWith(expect.objectContaining({ mode: 'vision' }))
  })

  it('stops a permission failure without a text fallback, and answers text when fallback is allowed', async () => {
    const denied = new Error("Error invoking remote method 'capture:screen': Screen recording permission denied")
    const blocked = render()
    window.toto.capture = vi.fn(async () => {
      throw denied
    })
    await expect(blocked.api.askScreen('Look')).resolves.toBeNull()
    expect(blocked.ask.run).not.toHaveBeenCalled()
    expect(blocked.setCaptureError).toHaveBeenCalledWith('Screen recording permission denied')
    const fallback = render()
    window.toto.capture = vi.fn(async () => {
      throw denied
    })
    const id = await fallback.api.askScreen('Typed', { allowTextFallback: true, redactPrompt: true })
    expect(id).toBe('run-1')
    expect(fallback.ask.run).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'answer', prompt: 'Typed', redactPrompt: true })
    )
  })

  it('answers from context after a private view, a cancel, or an empty capture failure', async () => {
    const { api, ask, setCaptureError } = render()
    window.toto.capture = vi.fn(async () => {
      throw new Error('Private View is on for this window')
    })
    await expect(api.askScreen('Look')).resolves.toBe('run-1')
    expect(setCaptureError).toHaveBeenCalledWith(expect.stringMatching(/Private View is on/))
    expect(ask.run).toHaveBeenCalledWith(expect.objectContaining({ mode: 'answer', prompt: 'Look' }))
    ask.run.mockClear()
    window.toto.capture = vi.fn(async () => {
      throw new Error('capture cancelled')
    })
    await expect(api.askScreen('Again')).resolves.toBe('run-1')
    expect(setCaptureError).toHaveBeenCalledWith('Couldn’t capture your screen. Answering from context only.')
    expect(ask.run).toHaveBeenCalledWith(expect.objectContaining({ mode: 'answer', prompt: 'Again' }))
  })

  it('drops a background screen description that arrives after the meeting changes', async () => {
    const { api, ask, meetingSessionRef } = render({
      settings: { providerReady: true, backgroundScreenContext: true }
    })
    let release: (ctx: { capturedAt: number } | null) => void = () => undefined
    window.toto.screenContext = vi.fn(
      () =>
        new Promise((resolve) => {
          release = resolve
        })
    )
    const pending = api.askScreen('Look')
    meetingSessionRef.current = { epoch: 4 }
    release({ capturedAt: 3 })
    await expect(pending).resolves.toBeNull()
    expect(window.toto.capture).not.toHaveBeenCalled()
    expect(ask.run).not.toHaveBeenCalled()
  })

  it('names a display mismatch and still sends the captured frame', async () => {
    const { api, ask, setCaptureError } = render()
    window.toto.capture = vi.fn(async () => ({ image: 'img', capturedAt: 5, displayMismatch: true }))
    await expect(api.askScreen('Look', { redactPrompt: true })).resolves.toBe('run-1')
    expect(setCaptureError).toHaveBeenCalledWith(CAPTURE_DISPLAY_MISMATCH_NOTICE)
    expect(ask.run).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'vision', image: 'img', prompt: 'Look', redactPrompt: true })
    )
  })

  it('reads a thrown string as a capture failure and still answers from context', async () => {
    const { api, ask, setCaptureError } = render()
    window.toto.capture = vi.fn(async () => {
      throw 'capture cancelled'
    })
    await expect(api.askScreen('Look')).resolves.toBe('run-1')
    expect(setCaptureError).toHaveBeenCalledWith('Couldn’t capture your screen. Answering from context only.')
    expect(ask.run).toHaveBeenCalledWith(expect.objectContaining({ mode: 'answer', prompt: 'Look' }))
  })

  it('falls through to a live capture when the background screen probe throws', async () => {
    const { api, ask } = render({ settings: { providerReady: true, backgroundScreenContext: true } })
    window.toto.screenContext = vi.fn(async () => {
      throw new Error('probe failed')
    })
    await expect(api.askScreen('Look')).resolves.toBe('run-1')
    expect(window.toto.capture).toHaveBeenCalled()
    expect(ask.run).toHaveBeenCalledWith(expect.objectContaining({ mode: 'vision', prompt: 'Look' }))
  })

  it('lets the first screen ask finish and refuses a second one that overlaps it', async () => {
    const { api, ask } = render()
    let release: (shot: { image: string; capturedAt: number }) => void = () => undefined
    window.toto.capture = vi.fn(
      () =>
        new Promise((resolve) => {
          release = resolve
        })
    )
    const first = api.askScreen('First')
    await expect(api.askScreen('Second')).resolves.toBeNull()
    release({ image: '', capturedAt: 8 })
    await expect(first).resolves.toBe('run-1')
    expect(ask.run).toHaveBeenCalledTimes(1)
    expect(ask.run).toHaveBeenCalledWith(expect.objectContaining({ mode: 'vision', image: '', prompt: 'First' }))
  })

  it('keeps an in-flight capture when the provider becomes unready with screenAsk off, and the next call bails', async () => {
    const first = render()
    let release: (shot: { image: string; capturedAt: number }) => void = () => undefined
    window.toto.capture = vi.fn(
      () =>
        new Promise((resolve) => {
          release = resolve
        })
    )
    const pending = first.api.askScreen('Look')
    const next = render({ settings: { screenAsk: false } })
    await expect(next.api.askScreen('Again')).resolves.toBeNull()
    release({ image: 'img', capturedAt: 4 })
    await expect(pending).resolves.toBe('run-1')
    expect(first.ask.run).toHaveBeenCalledWith(expect.objectContaining({ mode: 'vision', prompt: 'Look' }))
  })
})

describe('submit, speculative adopt, and answer controls', () => {
  it('asks a general question without the screen, so its answer can be saved, and a screen question with it', () => {
    const settings = { providerReady: true, visionAvailable: true, screenAsk: true, backgroundScreenContext: true }
    const plain = render({ input: 'What is the capital of Australia?', settings })
    plain.api.submit()
    expect(plain.ask.run.mock.calls[0][0]).not.toHaveProperty('wantsScreenContext')
    const screen = render({ input: 'What is this error?', settings })
    screen.api.submit()
    expect(screen.ask.run.mock.calls[0][0]).toHaveProperty('wantsScreenContext', true)
  })

  it('sends a typed question without a capture whether or not follow-up memory is live', () => {
    const off = render({ input: 'What changed?' })
    off.api.submit()
    expect(off.ask.run).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'answer', prompt: 'What changed?', inputOrigin: 'user-typed' })
    )
    expect(window.toto.capture).not.toHaveBeenCalled()
    const on = render({
      input: 'And the budget?',
      settings: { providerReady: true, visionAvailable: true, screenAsk: true, askFollowUpMemory: true },
      ask: askHandle({ answer: answer() })
    })
    on.api.lastTurnAtRef.current = Date.now()
    on.api.submit()
    expect(on.ask.run).toHaveBeenCalledWith(expect.objectContaining({ mode: 'answer', prompt: 'And the budget?' }))
    expect(window.toto.capture).not.toHaveBeenCalled()
  })

  it('blank enter looks at the screen, and a typed question during listen stays on the copilot and pins open', () => {
    const blank = render({ input: '   ' })
    blank.api.submit()
    expect(window.toto.capture).toHaveBeenCalled()
    vi.mocked(window.toto.capture).mockClear()
    const liveListen = { lines: [], text: () => 'them', listening: true, paused: false }
    const live = render({ input: 'Say this', listen: liveListen })
    live.api.submit()
    expect(live.setView).toHaveBeenCalledWith('copilot')
    expect(live.suggest.run).toHaveBeenCalled()
    expect(live.ask.run).not.toHaveBeenCalled()
    expect(window.toto.capture).not.toHaveBeenCalled()
    expect(window.toto.setOverlayPinned).toHaveBeenCalledWith(true)
    live.api.clearAnswer()
    expect(window.toto.setOverlayPinned).toHaveBeenCalledWith(false)
  })

  it('lets a second Enter on the empty box leave the running question alone', () => {
    const running = { streaming: true }
    const general = render({ input: '', ask: askHandle({ answer: answer(running) }) })
    general.api.submit()
    expect(window.toto.capture).not.toHaveBeenCalled()
    expect(general.ask.run).not.toHaveBeenCalled()
    const listen = { lines: [], text: () => 'them', listening: true, paused: false }
    const typed = render({ input: '', listen, suggest: askHandle({ answer: answer(running) }) })
    typed.api.submit()
    expect(window.toto.capture).not.toHaveBeenCalled()
    expect(typed.suggest.run).not.toHaveBeenCalled()
    // A card Métis started by itself is not a question anyone is waiting on.
    const card = answer({ streaming: true, outputIntent: 'ambient' })
    render({ input: '', listen, suggest: askHandle({ answer: card }) }).api.submit()
    expect(window.toto.capture).toHaveBeenCalledTimes(1)
  })

  it('keeps the words of the other side out of follow-up memory on Retry and Go deeper of a fact-check', () => {
    const quoted = answer({ label: 'Fact-check: "we need 22 shares"', prompt: `Claim: "${LAST_THEM_SLOT}"` })
    const { api } = render({ ask: askHandle({ answer: quoted }) })
    api.retryAnswer()
    expect(api.pendingUserRef.current).toBeNull()
    api.goDeeper()
    expect(api.pendingUserRef.current).toBeNull()
  })

  it('adopts a fresh speculative card and rejects a stale or gated one', () => {
    const key = transcriptStateKey('')
    const snapshot = { generation: 1 }
    const speculative = askHandle({
      answer: { id: 'spec-1', text: 'Say the date', streaming: false, error: null, prompt: '' }
    })
    const hit = render({ speculative, settings: { providerReady: true, instantSuggestions: true } })
    hit.api.specWatermarkRef.current = {
      lineCount: 2,
      at: 1,
      key,
      meetingStart: 10,
      runId: 'spec-1',
      snapshot
    }
    expect(hit.api.tryAdoptSpeculative()).toBe(true)
    const streaming = render({
      speculative: askHandle({ answer: { id: 'spec-1', text: 'x', streaming: true, error: null, prompt: '' } })
    })
    streaming.api.specWatermarkRef.current = hit.api.specWatermarkRef.current
    expect(streaming.api.tryAdoptSpeculative()).toBe(false)
    const gated = render({
      speculative,
      interventionGate: { isCurrent: () => false },
      settings: { providerReady: true, instantSuggestions: true }
    })
    gated.api.specWatermarkRef.current = { ...hit.api.specWatermarkRef.current }
    expect(gated.api.tryAdoptSpeculative()).toBe(false)
    const off = render({ speculative, settings: { providerReady: true, instantSuggestions: false } })
    off.api.specWatermarkRef.current = { ...hit.api.specWatermarkRef.current }
    expect(off.api.tryAdoptSpeculative()).toBe(false)
  })

  it('rejects a speculative card from another meeting, run, or transcript', () => {
    const key = transcriptStateKey('')
    const speculative = askHandle({
      answer: { id: 'spec-1', text: 'Say the date', streaming: false, error: null, prompt: '' }
    })
    const mark = {
      lineCount: 2,
      at: 1,
      key,
      meetingStart: 10,
      runId: 'spec-1',
      snapshot: { generation: 1 }
    }
    const shared = { speculative, settings: { providerReady: true, instantSuggestions: true } }
    const otherMeeting = render(shared)
    otherMeeting.api.specWatermarkRef.current = { ...mark, meetingStart: 9 }
    expect(otherMeeting.api.tryAdoptSpeculative()).toBe(false)
    const otherRun = render(shared)
    otherRun.api.specWatermarkRef.current = { ...mark, runId: 'older' }
    expect(otherRun.api.tryAdoptSpeculative()).toBe(false)
    const otherText = render({
      ...shared,
      listen: { lines: [], text: () => 'the transcript moved', listening: true, paused: false }
    })
    otherText.api.specWatermarkRef.current = { ...mark }
    expect(otherText.api.tryAdoptSpeculative()).toBe(false)
  })

  it('retries, goes deeper, stops the visible stream, and clears without leaving listen', () => {
    const ask = askHandle({ answer: answer({ label: 'Visible question' }) })
    const { api } = render({ ask })
    api.retryAnswer()
    expect(ask.retry).toHaveBeenCalled()
    expect(api.pendingUserRef.current).toEqual({ id: 'retry-1', q: 'Visible question' })
    api.goDeeper()
    expect(ask.deeper).toHaveBeenCalled()
    const copilot = render({
      view: 'copilot',
      ask: askHandle({ answer: answer({ streaming: true }) }),
      suggest: askHandle({ answer: answer({ id: 's', streaming: true }) })
    })
    copilot.api.onStop()
    expect(copilot.suggest.cancel).toHaveBeenCalledWith('user')
    expect(copilot.ask.cancel).not.toHaveBeenCalled()
    const listening = render({ listen: { lines: [], text: () => '', listening: true, paused: false } })
    listening.api.clearAnswer()
    expect(listening.ask.clear).toHaveBeenCalled()
    expect(listening.suggest.clear).toHaveBeenCalled()
    expect(listening.setView).not.toHaveBeenCalled()
    const idle = render()
    idle.api.clearAnswer()
    expect(idle.setView).toHaveBeenCalledWith('answer')
  })

  it('Stop ends a running question first, then the summary, and nothing when neither runs', () => {
    const running = (id: string): Ask => askHandle({ answer: answer({ id, streaming: true }) })
    const both = render({ view: 'review', ask: running('question'), recap: running('summary') })
    both.api.onStop()
    expect(both.ask.cancel).toHaveBeenCalledWith('user')
    expect(both.recap.cancel).not.toHaveBeenCalled()
    const summary = render({ view: 'review', recap: running('summary') })
    summary.api.onStop()
    expect(summary.recap.cancel).toHaveBeenCalledWith('user')
    const idle = render({ view: 'review' })
    idle.api.onStop()
    expect(idle.ask.cancel).not.toHaveBeenCalled()
    expect(idle.suggest.cancel).not.toHaveBeenCalled()
    expect(idle.recap.cancel).not.toHaveBeenCalled()
  })

  it('warms the on-device model for a typed question only once the summary is written', () => {
    const typing = { input: 'Who signs it?', settings: { providerReady: true, localFallbackReady: true } }
    render({ ...typing, recap: askHandle({ answer: answer({ streaming: true }) }) })
    expect(window.toto.localPrewarm).not.toHaveBeenCalled()
    render({ ...typing, recap: askHandle({ answer: answer() }) })
    expect(window.toto.localPrewarm).toHaveBeenCalledExactlyOnceWith('Who signs it?')
  })

  it('retry and go-deeper do nothing when the answer has no prompt', () => {
    const ask = askHandle({ answer: answer({ prompt: '' }) })
    const { api } = render({ ask })
    api.retryAnswer()
    api.goDeeper()
    expect(ask.retry).not.toHaveBeenCalled()
    expect(ask.deeper).not.toHaveBeenCalled()
  })
})

describe('the suggestion prepared in the background', () => {
  it('is asked for as one that nobody sees yet, so Quiet mode owes no card for it', () => {
    const { speculative } = render()
    shadowSeen.run?.()
    expect(speculative.run).toHaveBeenCalledWith(expect.objectContaining({ mode: 'suggest', outputIntent: 'prepared' }))
  })
})

describe('the reminder that a meeting ends without a next step', () => {
  const said = ['The pilot looked good.', 'The export was slow.', 'The search was the favourite part.']
  const lines = [...Array.from({ length: 11 }, (_, i) => said[i % 3]), 'We are out of time, thanks everyone.'].map(
    (text, i) => ({ speaker: i % 2 ? 'you' : 'them', text, t: i })
  )
  const listen = { lines, text: () => 'said', listening: true, paused: false }
  const asked = (over: Record<string, unknown>) =>
    render({ listen, settings: { providerReady: true, ...over } }).suggest.run.mock.calls.length

  it('comes by itself once, and never with "Only when I ask"', () => {
    expect(asked({ interruptionMode: 'questions' })).toBe(1)
    host.reset()
    expect(asked({ interruptionMode: 'manual' })).toBe(0)
    host.reset()
    expect(asked({ interruptionMode: 'questions', autoSuggest: false })).toBe(0)
  })
})

describe('screenMissed notice', () => {
  it('shows the lost-screen notice and clears only that notice', () => {
    const missed = render({ ask: askHandle({ answer: answer({ screenMissed: true }) }) })
    expect(missed.setCaptureError).toHaveBeenCalledWith(SCREEN_CONTEXT_LOST_NOTICE)
    const cleared = render({ ask: askHandle({ answer: answer({ screenMissed: false }) }) })
    const updater = cleared.setCaptureError.mock.calls.at(-1)?.[0] as (prev: string | null) => string | null
    expect(updater(SCREEN_CONTEXT_LOST_NOTICE)).toBeNull()
    expect(updater('Couldn’t capture your screen. Answering from context only.')).toBe(
      'Couldn’t capture your screen. Answering from context only.'
    )
  })
})

describe('screenMissed notice while screen access is off', () => {
  it('says screen access is off, and does not point to Capture screen', () => {
    const off = render({
      ask: askHandle({ answer: answer({ screenMissed: true }) }),
      settings: { providerReady: true, screenAsk: false }
    })
    expect(off.setCaptureError).toHaveBeenLastCalledWith(
      'Screen access is off, so Métis did not look at your screen. Turn it on in Settings, Privacy.'
    )
  })
})

describe('focus dedupe, speculative races, and a provider change mid-stream', () => {
  it('focuses a finished answer once, and again only when its id changes', () => {
    const ask = askHandle({ answer: answer({ id: 'a1' }) })
    const input = deps({ ask, view: 'answer' })
    host.render(() => useAskController(input as unknown as Parameters<typeof UseAskController>[0]))
    expect(input.setFocusSignal).toHaveBeenCalledTimes(1)
    host.render(() => useAskController(input as unknown as Parameters<typeof UseAskController>[0]))
    expect(input.setFocusSignal).toHaveBeenCalledTimes(1)
    ask.answer = answer({ id: 'a2', streaming: true })
    host.render(() => useAskController(input as unknown as Parameters<typeof UseAskController>[0]))
    expect(input.setFocusSignal).toHaveBeenCalledTimes(1)
    ask.answer = answer({ id: 'a2', error: 'failed' })
    host.render(() => useAskController(input as unknown as Parameters<typeof UseAskController>[0]))
    expect(input.setFocusSignal).toHaveBeenCalledTimes(1)
    ask.answer = answer({ id: 'a2' })
    host.render(() => useAskController(input as unknown as Parameters<typeof UseAskController>[0]))
    expect(input.setFocusSignal).toHaveBeenCalledTimes(2)
  })

  it('remembers the question typed in a call until the next one starts: a crash ends listening before it is read', () => {
    const suggest = askHandle({ run: vi.fn(() => 'typed-1') })
    const at = (listening: boolean) => ({ suggest, listen: { lines: [], text: () => '', listening, paused: false } })
    render({ ...at(true), input: 'Who signs it?' }).api.submit()
    expect(render(at(false)).api.typedSuggestion()).toEqual({ id: 'typed-1', text: 'Who signs it?' })
    expect(render(at(true)).api.typedSuggestion().id).toBeNull()
  })

  it('clears a painted speculative card when the meeting ends or a real suggestion arrives', () => {
    const listen = { lines: [] as [], text: () => '', listening: true, paused: false }
    const suggest = askHandle()
    const input = deps({
      listen,
      suggest,
      settings: { providerReady: true, instantSuggestions: true }
    })
    input.speculative.answer = { id: 'spec-1', text: 'Say this', streaming: false, error: null, prompt: '' }
    const paint = (): ReturnType<typeof useAskController> =>
      host.render(() => useAskController(input as unknown as Parameters<typeof UseAskController>[0]))
    const first = paint()
    first.specWatermarkRef.current = {
      lineCount: 1,
      at: 1,
      key: transcriptStateKey(''),
      meetingStart: 10,
      runId: 'spec-1',
      snapshot: { generation: 1 }
    }
    expect(first.tryAdoptSpeculative()).toBe(true)
    listen.listening = false
    expect(paint().showSpec).toBe(false)
    listen.listening = true
    const again = paint()
    again.specWatermarkRef.current = {
      lineCount: 1,
      at: 1,
      key: transcriptStateKey(''),
      meetingStart: 10,
      runId: 'spec-1',
      snapshot: { generation: 1 }
    }
    expect(again.tryAdoptSpeculative()).toBe(true)
    suggest.answer = answer({ id: 'live-1' })
    expect(paint().showSpec).toBe(false)
  })

  it('still cancels the visible stream after the provider gate closes', () => {
    const ask = askHandle({ answer: answer({ streaming: true }) })
    const suggest = askHandle({ answer: answer({ id: 's', streaming: true }) })
    const input = deps({ ask, suggest, view: 'answer', settings: { providerReady: true } })
    const run = (): ReturnType<typeof useAskController> =>
      host.render(() => useAskController(input as unknown as Parameters<typeof UseAskController>[0]))
    run()
    input.settings = {}
    const closed = run()
    expect(closed.requireProvider()).toBe(false)
    closed.onStop()
    expect(ask.cancel).toHaveBeenCalledWith('user')
    expect(suggest.cancel).not.toHaveBeenCalled()
    closed.submit()
    expect(ask.run).not.toHaveBeenCalled()
  })

  it('does not send a blank ask when the screen cannot be used', () => {
    const quiet = render({
      input: '   ',
      settings: { providerReady: true, visionAvailable: false, screenAsk: false }
    })
    quiet.api.submit()
    expect(quiet.ask.run).not.toHaveBeenCalled()
    expect(quiet.suggest.run).not.toHaveBeenCalled()
    expect(window.toto.capture).not.toHaveBeenCalled()
  })

  it('drops an assist when the meeting changes during the capture', async () => {
    const { api, suggest, meetingSessionRef } = render({
      settings: { providerReady: true, screenAsk: true, visionAvailable: true }
    })
    let release: (shot: { image: string; capturedAt: number }) => void = () => undefined
    window.toto.capture = vi.fn(
      () =>
        new Promise((resolve) => {
          release = resolve
        })
    )
    const pending = api.assist()
    meetingSessionRef.current = { epoch: 9 }
    release({ image: 'img', capturedAt: 5 })
    await pending
    expect(suggest.run).not.toHaveBeenCalled()
  })

  it('stops an assist on a denied screen permission and does not suggest from text', async () => {
    const { api, suggest, setCaptureError } = render({
      listen: { lines: [], text: () => 'them', listening: true, paused: false },
      settings: { providerReady: true, screenAsk: true, visionAvailable: true }
    })
    window.toto.capture = vi.fn(async () => {
      throw new Error('Screen recording permission denied')
    })
    await api.assist()
    expect(setCaptureError).toHaveBeenCalledWith('Screen recording permission denied')
    expect(suggest.run).not.toHaveBeenCalled()
  })

  it('expands both Circle minimize and parked Hide/Settings chrome when a spoken question arrives', () => {
    const unminimize = vi.fn()
    const revealForVoiceAsk = vi.fn()
    render({
      minimized: true,
      unminimize,
      revealForVoiceAsk,
      settings: { onboardingDone: true, providerReady: true }
    })
    voiceAskSeen.deps?.gates().expand()
    expect(unminimize).toHaveBeenCalledTimes(1)
    expect(revealForVoiceAsk).toHaveBeenCalledTimes(1)
  })
})
