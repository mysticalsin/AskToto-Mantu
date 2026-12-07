import { useCallback, useEffect, useMemo, useRef, useState, startTransition } from 'react'
import type {
  PublicSettings,
  SettingsPatch,
  PlatformPermissions,
  StreamDelta,
  StreamDone,
  StreamError,
  StreamMeta,
  TestKeyResponse,
  ProfileRecoveryResult,
  AuthStatus,
  SignInResult
} from '@shared/ipc'
import type { ProviderId } from '@shared/providers'
import { composerAttachments } from './lib/composer-attachments'
import { runPermissionRefresh, type PermissionRefreshEnv } from './lib/permission-refresh'
import { signInUntilSessionVisible } from './lib/post-auth-load'
import { applyPermissionPoll } from './lib/same-platform-permissions'
import { reportCardOutcomeAfterReceipt, reportDisplayReceiptWhenPainted } from './lib/display-receipt'
import { lexicalDuplicateScore, SuggestionCardController } from './lib/duplicate-review'
import { buildAskStart } from './lib/ask-start'
import { getActiveMode } from './lib/active-mode'
import { screenFlagsFromMeta, type AnswerState, type AskRequest } from './lib/ask-types'
import { notifyCoachPartition, subscribeCoachPartition } from './lib/coach-partition'
export { useQuietRelease } from './lib/quiet-release'
export { applyCoachSignOut } from './coach/apply-sign-out'

export function uid(): string {
  return Math.random().toString(36).slice(2) + Date.now().toString(36)
}

// SHRINK is committed in two stages (see measureAndPush's shrink branch) — both cancelled the same
// way by the unconditional clearTimeout at the top of measureAndPush, so neither stage adds latency
// to a stream that's still actively producing content; they only delay commitment while it might be.
//
// Stage 1 (SHRINK_SETTLE_MS): after the window has been quiet for this long, commit a shrink
// QUANTIZED to the same 24px grid GROW uses (not the exact measured height). Streamed markdown
// reflows transiently — an incomplete bold/list/link token resolving, a code block's async syntax
// highlighting mounting — and for a beat the measured height can dip even though more (taller)
// content is still arriving a moment later. Measured directly during the jank investigation: a 140ms
// settle let one of these dips commit an EXACT shrink (312px -> 266px), and the very next streamed
// token grew straight back past it (266 -> 288 -> 312, round-tripped within ~230ms) — a visible
// shrink-then-grow "twitch". Bumping the settle to 300ms alone cut that (measured across 27 trials:
// 3/10 streamed answers showing a reversal before, 2/17 after) but couldn't fully close it — an EXACT
// shrink commit almost never lands exactly on grow's 24px grid, so the instant more content arrives,
// grow's own comparison (`h >= lastSentRef`) is essentially guaranteed to fire, turning every
// shrink-then-recover into a SECOND, visible correction. Quantizing stage 1 the same way GROW is
// quantized means the next tick is either a no-op (already matches) or one small step, not a 46-66px
// round trip.
const SHRINK_SETTLE_MS = 300
// Stage 2: once stage 1's quantized shrink has ALSO been quiet for this long, commit the exact
// measured height for a snug final resting size (the window hugging its content tightly once truly
// idle is worth keeping — it's what the original single-stage code did). Short, because by this point
// stage 1 already confirmed the quiet; this is only insurance against one more late-arriving tick.
const SHRINK_HUG_MS = 200

/**
 * Reports content height to the main process so the transparent window hugs the UI.
 * Returns a CALLBACK ref so it always tracks the live element — the overlay's root alternates
 * between the bar `<div>` and the full-window Settings/onboarding/sign-in branches, which unmount
 * and remount the node; a one-time `ref.current` capture would keep observing a detached div and
 * stop resizing after the first Settings round-trip.
 */
export function useAutoResize(): (el: HTMLElement | null) => void {
  const roRef = useRef<ResizeObserver | null>(null)
  const moRef = useRef<MutationObserver | null>(null)
  const rafRef = useRef(0)
  // Microtask fallback paired with rafRef. A transparent, always-on-top overlay can be backgrounded by
  // macOS page-visibility handling: requestAnimationFrame AND setTimeout then stop firing, while a queued
  // microtask can still drain. Crucially, a microtask always runs before the next visible animation frame,
  // so using it while visible would defeat rAF batching and force one layout/IPC resize per observer burst.
  // Restrict the fallback to the explicit hidden signal instead.
  const microRef = useRef(false)
  const shrinkRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastSentRef = useRef(0) // last height pushed to main — dedups so a stream can't pump setBounds
  const lastSentWidthRef = useRef(0) // last reported width — 0 until a [data-hug-width] view reports one
  return useCallback((el: HTMLElement | null) => {
    roRef.current?.disconnect()
    roRef.current = null
    moRef.current?.disconnect()
    moRef.current = null
    cancelAnimationFrame(rafRef.current)
    rafRef.current = 0
    microRef.current = false
    if (shrinkRef.current) {
      clearTimeout(shrinkRef.current)
      shrinkRef.current = null
    }
    if (!el) return
    // A genuine view swap (Bar<->Settings/onboarding/sign-in) attaches a brand-new, unrelated element.
    // Reset the dedup baseline so this view's first send() is judged against a fresh 0, not the PREVIOUS
    // view's last-sent height — otherwise a shorter new view wrongly reads as a SHRINK (line 108) and gets
    // held back by the 140ms settle debounce meant only for a streaming answer settling in place.
    lastSentRef.current = 0
    lastSentWidthRef.current = 0
    const readSurfaceView = (): string =>
      typeof el.getAttribute === 'function' ? (el.getAttribute('data-surface-view') ?? '') : ''
    let lastSurfaceView = readSurfaceView()
    const push = (h: number, w?: number): void => {
      // Idempotent on height alone unless a width report is present AND changed — a view with no
      // [data-hug-width] element (the common case) never has anything new to say about width.
      if (h === lastSentRef.current && (w === undefined || w === lastSentWidthRef.current)) return
      lastSentRef.current = h
      if (w !== undefined) lastSentWidthRef.current = w
      window.toto.resize(h, w)
    }
    // el.getBoundingClientRect().height reflects only el's own normal-flow box — a position:absolute
    // descendant (a popover/dropdown, e.g. Bar's mode picker) never affects an ancestor's measured
    // height, by CSS layout definition, even though it renders correctly and visibly in the DOM. Without
    // accounting for it here, the window never grows to fit it: the dropdown is real, on-screen for
    // Electron's purposes, and invisibly clipped by a window frame that stopped at the bar's own height.
    // Any element needing to extend past el's box marks itself with data-overlay to opt into this.
    const measure = (): { height: number; width?: number } => {
      const rect = el.getBoundingClientRect()
      let bottom = rect.bottom
      // data-overlay is only ever mounted by the (usually-closed) mode popover — querySelectorAll always
      // walks the full subtree even when nothing matches, and this runs on every MutationObserver firing,
      // which during a streaming answer is roughly every animation frame (Streamdown/CodeBlock mutate the
      // DOM continuously as tokens arrive). querySelector (singular) short-circuits at the first match, so
      // the overwhelmingly common "no overlay mounted" case skips straight past instead of enumerating —
      // only fall back to querySelectorAll (to correctly max() over more than one) once we know there's at
      // least one to look at.
      if (el.querySelector('[data-overlay]')) {
        el.querySelectorAll<HTMLElement>('[data-overlay]').forEach((node) => {
          const r = node.getBoundingClientRect()
          if (r.bottom > bottom) bottom = r.bottom
        })
      }
      // el itself is always the full window width (it's the shared centering/layout root for every view),
      // so it can never report a meaningful WIDTH the way it already does for height. A view whose visible
      // surface is narrower than the window — today only the collapsed control mini-pill — opts in by
      // marking its own shrink-to-fit element with data-hug-width; every other view has none, so width
      // stays unreported and that view's window width is untouched (unaffected by this at all).
      // Report the hug target's NATURAL width, not its rendered rect: when the window is already
      // narrow (minimize shrinks it before the pill's first report), flex squeezes the pill to the
      // window and rect.width just echoes that squeeze back — the window then settles too small and
      // amputates the pill's right end (the mic button was cut in half). scrollWidth is layout truth
      // regardless of the squeeze; it's padding-box, so add the borders back.
      const hugTarget = el.querySelector<HTMLElement>('[data-hug-width]')
      const width = hugTarget
        ? Math.ceil(
            Math.max(
              hugTarget.getBoundingClientRect().width,
              hugTarget.scrollWidth + (hugTarget.offsetWidth - hugTarget.clientWidth)
            )
          )
        : undefined
      return { height: Math.ceil(bottom - rect.top), width }
    }
    const measureAndPush = (): void => {
      // A measure just ran, so cancel the sibling scheduler (rAF or the queued microtask) that hasn't.
      cancelAnimationFrame(rafRef.current)
      rafRef.current = 0
      microRef.current = false
      const surfaceView = readSurfaceView()
      if (surfaceView !== lastSurfaceView) {
        lastSurfaceView = surfaceView
        lastSentRef.current = 0
      }
      const m = measure()
      // Quantize the GROW path to a 24px step so a streaming answer's per-frame growth coalesces into
      // far fewer resize IPCs instead of one per tiny reflow. The shrink branch below stages onto the
      // SAME grid first (see SHRINK_SETTLE_MS/SHRINK_HUG_MS) before it ever lands the exact final height.
      const h = Math.ceil((m.height + 2) / 24) * 24
      if (shrinkRef.current) {
        clearTimeout(shrinkRef.current)
        shrinkRef.current = null
      }
      if (m.width !== undefined) {
        // A width report comes only from the collapsed control pill (data-hug-width), which is fully
        // static. Push its EXACT height (not the 24px-quantized grow step `h`): the pill is ~54px, which
        // `h` rounds up to 72, leaving ~18px of dead space below it. Exact height makes the window hug the
        // pill; width still lands on the frame after the main-process guess resize, one clean settle.
        push(m.height + 2, m.width)
      } else if (h >= lastSentRef.current) {
        push(h) // GROW immediately — streaming text must never clip behind the window edge
      } else {
        // SHRINK: two-stage commit — see SHRINK_SETTLE_MS/SHRINK_HUG_MS's own comments for the
        // measured shrink/grow whiplash this guards against and why quantizing stage 1 is what
        // actually closes it (a plain longer debounce only reduces how often the race is lost).
        shrinkRef.current = setTimeout(() => {
          shrinkRef.current = null
          const m2 = measure()
          const h2 = Math.ceil((m2.height + 2) / 24) * 24
          if (h2 >= lastSentRef.current) return // content recovered before stage 1 committed — no-op
          push(h2, m2.width)
          // Stage 2: only reached once stage 1's OWN commit has also gone quiet for SHRINK_HUG_MS
          // (any new measureAndPush in the meantime cancels this exactly like it cancels stage 1).
          shrinkRef.current = setTimeout(() => {
            shrinkRef.current = null
            const m3 = measure()
            push(m3.height + 2, m3.width) // exact tight hug, now that nothing has re-triggered a measure
          }, SHRINK_HUG_MS)
        }, SHRINK_SETTLE_MS)
      }
    }
    const send = (): void => {
      // rAF is the frame-coalesced fast path. Never queue a visible-state microtask: it always drains before
      // the next animation frame and would cancel that batch. Page Visibility is the explicit condition for
      // the frozen-safe fallback; timers are no help there because they are frozen alongside rAF.
      if (!rafRef.current) rafRef.current = requestAnimationFrame(measureAndPush)
      if (!microRef.current && typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        microRef.current = true
        void Promise.resolve().then(() => {
          microRef.current = false
          // If the renderer became visible before this drains, preserve its pending frame instead.
          if (rafRef.current && document.visibilityState === 'hidden') measureAndPush()
        })
      }
    }
    const ro = new ResizeObserver(send)
    ro.observe(el)
    roRef.current = ro
    // A data-overlay or data-hug-width element mounting/unmounting (e.g. opening the mode picker) doesn't
    // change el's own box size, so ResizeObserver alone never fires for it. Filter mutations so ordinary
    // streaming markdown text/element insertions (already covered by ResizeObserver when height changes)
    // do not force synchronous getBoundingClientRect() + querySelector() scans on every token frame.
    const isOverlayOrHugNode = (node: Node): boolean => {
      if (node.nodeType !== 1) return false
      const element = node as Element
      return (
        element.hasAttribute('data-overlay') ||
        element.hasAttribute('data-hug-width') ||
        (typeof element.querySelector === 'function' && Boolean(element.querySelector('[data-overlay], [data-hug-width]')))
      )
    }
    const mo = new MutationObserver((records) => {
      for (const rec of records) {
        if (rec.type === 'attributes') {
          send()
          return
        }
        for (let i = 0; i < rec.addedNodes.length; i += 1) {
          if (isOverlayOrHugNode(rec.addedNodes[i])) {
            send()
            return
          }
        }
        for (let i = 0; i < rec.removedNodes.length; i += 1) {
          if (isOverlayOrHugNode(rec.removedNodes[i])) {
            send()
            return
          }
        }
      }
    })
    mo.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-surface-view'] })
    moRef.current = mo
    send()
  }, [])
}

export { answerEnding, type AnswerState, type AskRequest } from './lib/ask-types'

/** Owns the streaming answer lifecycle over IPC. */
export function useAsk(): {
  answer: AnswerState | null
  run: (req: AskRequest) => string
  currentId: () => string | null
  fail: (error: string, label?: string) => string
  retry: () => string
  deeper: () => string
  cancel: (by?: 'user') => AnswerState | null
  clear: () => void
} {
  const [answer, setAnswer] = useState<AnswerState | null>(null)
  // Lifecycle events can arrive before React paints (or during cancellation IPC). Keep the current
  // snapshot synchronously so callers can rescue exact pending notes before clear/reset/navigation.
  const answerRef = useRef<AnswerState | null>(null)
  const idRef = useRef<string>('')
  const lastReqRef = useRef<AskRequest | null>(null) // last request, so Retry can replay vision verbatim
  const lastFilesRef = useRef<ReturnType<typeof composerAttachments.takeForSend>>({}) // what that send carried
  // True once an Answer/Copilot state has been painted at least once this session — follow-up asks can
  // setAnswer synchronously (faster TTFT) because the lazy chunk is already mounted; the FIRST mount
  // still needs startTransition to avoid React #426 (see run() below).
  const answerMountedRef = useRef(false)
  if (answer) answerMountedRef.current = true
  // Batch streamed tokens to one flush per animation frame. Without this, every token re-renders the
  // whole markdown answer and Streamdown re-lexes the entire growing string → O(n^2) on fast providers.
  const pendingRef = useRef('')
  const rafRef = useRef(0)
  const firstTokenSentRef = useRef(false) // first delta flushes synchronously (min TTFT); rest batch per RAF
  // True from run() until the NEW request's first chunk of real output lands. The previous text is kept in state (the card shows Thinking meanwhile, awaitingFirst) and the first flush REPLACES rather than appends to it, so stale text never gets old content prefixed onto it. If the request ends with no real output at all (onDone/onError with zero deltas), the stale text is cleared then instead, so a copy/feedback action can never act on the wrong answer.
  const pendingReplaceRef = useRef(false)
  const updateAnswer = useCallback(
    (update: (current: AnswerState | null) => AnswerState | null): AnswerState | null => {
      const next = update(answerRef.current)
      answerRef.current = next
      // All first-mount publications, including a fast terminal event, stay in the transition lane so
      // lazy Answer/Copilot mounting cannot suspend synchronous input (React #426).
      if (answerMountedRef.current) setAnswer(next)
      else startTransition(() => setAnswer(next))
      return next
    },
    []
  )

  // G71: card identity and the guarded duplicate review. All review logic lives in SuggestionCardController.
  const revisionRef = useRef(0) // monotonic per hook; bumps on every visible card change
  const previousCardRef = useRef<{ askId: string; card: AnswerState } | null>(null)
  const cardsRef = useRef<SuggestionCardController | null>(null)
  const cards = useCallback((): SuggestionCardController => {
    cardsRef.current ??= new SuggestionCardController({
      reviewer: (previous, candidate) => lexicalDuplicateScore(previous, candidate),
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
      onRollback: (previous, replacedAskId) => {
        if (answerRef.current?.id !== replacedAskId) return false
        updateAnswer(() => ({ ...previous, revision: ++revisionRef.current }))
        return true
      },
      onOutcome: reportCardOutcomeAfterReceipt
    })
    return cardsRef.current
  }, [updateAnswer])
  useEffect(
    () => () => {
      cardsRef.current?.dispose()
      cardsRef.current = null // a remount (StrictMode) gets a fresh controller, never a disposed one
    },
    []
  )

  const flush = useCallback((): void => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current)
    rafRef.current = 0
    const chunk = pendingRef.current
    if (!chunk) return
    const id = idRef.current
    const replace = pendingReplaceRef.current
    pendingRef.current = ''
    pendingReplaceRef.current = false
    updateAnswer((a) => (a && a.id === id ? { ...a, text: replace ? chunk : a.text + chunk, awaitingFirst: false } : a))
  }, [updateAnswer])

  const finishCurrent = useCallback(
    (completion: 'complete' | 'incomplete', error: string | null, stoppedByUser = false): AnswerState | null => {
      const id = idRef.current
      if (!id) return answerRef.current
      flush() // includes current tokens that have not reached their animation frame or first paint
      idRef.current = '' // terminal ownership ends now; duplicate or late IPC events are inert
      if (completion === 'incomplete') cardsRef.current?.invalidate('incomplete')
      const noOutput = pendingReplaceRef.current
      pendingReplaceRef.current = false
      return updateAnswer((a) =>
        a && a.id === id
          ? {
              ...a,
              streaming: false,
              completion,
              error,
              ...(stoppedByUser ? { stoppedByUser } : {}),
              text: noOutput ? '' : a.text,
              usedScreen: noOutput ? false : a.usedScreen
            }
          : a
      )
    },
    [flush, updateAnswer]
  )

  useEffect(() => {
    const offDelta = window.toto.onDelta((d: StreamDelta) => {
      if (!idRef.current || d.id !== idRef.current) return
      pendingRef.current += d.text
      // Flush the FIRST token synchronously — that's the moment perceived latency is set; a RAF here would
      // add ~16ms to time-to-first-token. Everything after is batched per frame to avoid O(n^2) re-lexing.
      if (!firstTokenSentRef.current) {
        firstTokenSentRef.current = true
        flush()
        // Painted-or-finished, not replaced: a newer request owning idRef means this card was swapped out.
        if (lastReqRef.current?.mode === 'suggest') {
          if (answerRef.current?.id === d.id) cards().painted(answerRef.current)
          reportDisplayReceiptWhenPainted(d.id, () => idRef.current === d.id || !idRef.current)
        }
      } else if (!rafRef.current) {
        rafRef.current = requestAnimationFrame(flush)
      }
    })
    const offDone = window.toto.onDone((d: StreamDone) => {
      if (!idRef.current || d.id !== idRef.current) return
      const final = finishCurrent('complete', null)
      if (lastReqRef.current?.mode === 'suggest' && final?.id === d.id && final.completion === 'complete') {
        const previous = previousCardRef.current
        cards().completed(final, previous?.askId === d.id ? previous.card : null)
      }
    })
    const offMeta = window.toto.onMeta((m: StreamMeta) => {
      if (!idRef.current || m.id !== idRef.current) return
      updateAnswer((a) =>
        a && a.id === m.id
          ? {
              ...a,
              provider: m.provider,
              tier: m.tier,
              instant: m.instant,
              cached: m.cached,
              savedTokens: m.savedTokens,
              // Screen grounding is MAIN's verdict, not ours: run() below can only set usedScreen from
              // the INTENT flag it sent, and on the fast path main decides at send time whether its on-device description still existed (MQA-180). Absent = no verdict (plain/vision asks), so the optimistic value stands.
              ...(screenFlagsFromMeta(m.usedScreen, lastReqRef.current) ?? {})
            }
          : a
      )
    })
    const offErr = window.toto.onError((e: StreamError) => {
      if (!idRef.current || e.id !== idRef.current) return
      // Cancellation detaches before IPC. A still-owned error is real even if it says "abort" or "cancel"; keep partial text, never swallow it.
      finishCurrent('incomplete', e.message || 'The request failed. Try again.')
    })
    return () => {
      offDelta()
      offDone()
      offMeta()
      offErr()
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
    }
  }, [cards, finishCurrent, flush, updateAnswer])

  const resetBuffer = useCallback((): void => {
    pendingRef.current = ''
    firstTokenSentRef.current = false // next request sync-flushes its own first token
    pendingReplaceRef.current = true // next request's first chunk replaces (not appends to) old text
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = 0
    }
  }, [])

  const run = useCallback(
    (req: AskRequest, replay: false | 'retry' | 'deeper' = false): string => {
      lastReqRef.current = req // remember the full request (mode + image) so Retry replays it exactly
      const previousId = idRef.current
      idRef.current = '' // reject the old request even if cancel IPC synchronously emits callbacks
      if (previousId) void window.toto.cancel(previousId)
      resetBuffer()
      const id = uid()
      idRef.current = id
      // Deliberately keep the PREVIOUS answer's text on screen (not blanked to '') until this request's
      // first real chunk lands — see pendingReplaceRef above.
      //
      // startTransition: this is the update that mounts <Answer>/<Copilot> for the FIRST time in a fresh
      // session (answer flips null -> non-null), in DIRECT response to synchronous input (Enter keydown, a
      // toolbar click). Those are lazy-loaded chunks (App.tsx) with no Suspense boundary around their
      // inline bar-body render slot — if the chunk hasn't resolved yet, an un-transitioned update suspends
      // mid-synchronous-input and React throws #426 ("Métis hit a snag"), exactly like the view-switch
      // hazard App.tsx's setView already documents and fixes the same way. Reproduced physically via
      // Spotlight Ref's ask.fail() (no provider gate, so it's the very first render in a fresh session) —
      // App.tsx also warms both chunks on mount to shrink the window further, but that alone does not
      // prevent the crash: React always suspends a lazy component's very FIRST render attempt regardless of
      // whether the module is already cached, so the transition wrap is the actual fix; the warm-up just
      // makes it resolve on the very next tick instead of after a real network/parse wait.
      //
      // Follow-up asks (Answer already mounted): paint synchronously so the first stream delta never races
      // a deferred transition and drops / delays TTFT.
      const shown = answerRef.current
      previousCardRef.current =
        req.mode === 'suggest' && shown?.ephemeral && shown.completion === 'complete' && shown.text
          ? { askId: id, card: shown }
          : null
      if (req.mode === 'suggest') cards().superseded()
      else cardsRef.current?.invalidate('non-suggest')
      updateAnswer((prev) => ({
        id,
        cardId: id,
        revision: ++revisionRef.current,
        text: prev?.text ?? '',
        streaming: true,
        awaitingFirst: true,
        completion: 'pending',
        error: null,
        prompt: req.prompt ?? '',
        label: req.label,
        kind: req.kind,
        outputIntent: req.outputIntent ?? 'direct',
        usedScreen: req.mode === 'vision' || !!req.wantsScreenContext,
        ephemeral: req.mode === 'suggest',
        modeId: getActiveMode()
      }))
      // The composer's files ride only the owner's own typed send (inputOrigin 'user-typed'); an automatic ask
      // never takes them. Retry resends what that send carried: main refuses with its own copy once it has consumed
      // the file, instead of answering ungrounded. Go deeper builds from the conversation as it is now, file-free.
      if (!replay) lastFilesRef.current = req.inputOrigin === 'user-typed' ? composerAttachments.takeForSend() : {}
      else if (replay === 'deeper') lastFilesRef.current = {}
      void window.toto.ask({ ...buildAskStart(id, req), ...lastFilesRef.current }).catch(() => {
        // A rejected IPC start may have no stream event. Settle only its still-owned run, using local
        // copy rather than exposing arbitrary transport details. Late rejections cannot undo success.
        if (idRef.current === id) finishCurrent('incomplete', 'Could not start the response. Please try again.')
      })
      return id
    },
    [resetBuffer, updateAnswer, finishCurrent, cards]
  )

  const fail = useCallback(
    (error: string, label = ''): string => {
      const previousId = idRef.current
      idRef.current = ''
      if (previousId) void window.toto.cancel(previousId)
      resetBuffer()
      const id = uid()
      lastReqRef.current = null
      // Same #426 hazard/fix as run() above — fail() is the path a gate-free entry point (e.g. Spotlight
      // Ref with no ref agent configured) uses to mount <Answer> for the very first time in a session.
      cardsRef.current?.invalidate('fail')
      updateAnswer(() => ({
        id,
        cardId: id,
        revision: ++revisionRef.current,
        text: '',
        streaming: false,
        completion: 'incomplete',
        error,
        prompt: '',
        label
      }))
      return id
    },
    [resetBuffer, updateAnswer]
  )

  const cancel = useCallback(
    (by?: 'user') => {
      const id = idRef.current
      const snapshot = finishCurrent('incomplete', null, by === 'user') // drains and detaches BEFORE IPC; nothing to retain
      if (id) void window.toto.cancel(id)
      return snapshot
    },
    [finishCurrent]
  )

  const clear = useCallback((): void => {
    // Abort any in-flight stream first — clearing UI without cancel left main producing tokens for an
    // orphaned id (onDelta drops them once idRef is wiped, but the provider call still burned quota).
    const id = idRef.current
    idRef.current = ''
    resetBuffer()
    cardsRef.current?.invalidate('clear')
    revisionRef.current += 1
    updateAnswer(() => null)
    if (id) void window.toto.cancel(id)
  }, [resetBuffer, updateAnswer])

  useEffect(() => subscribeCoachPartition(() => { clear(); notifyCoachPartition() }), [clear])

  // Replay the last request EXACTLY (same mode + screenshot + prompt) so retrying a vision answer re-sends
  // the image instead of silently re-asking text-only and getting a blind "I can't see your screen" answer.
  // One deliberate exception to "exactly": main's fresh-question boundary (IPC.askStart) re-evaluates at
  // replay time, so a replay outside a meeting with follow-up memory off (the default) — or past the idle
  // window — answers fresh, same as any other plain ask. Contamination-free beats replay-continuity.
  const retry = useCallback(
    (): string => (lastReqRef.current ? run({ ...lastReqRef.current, bypassCache: true }, 'retry') : ''),
    [run]
  )

  // "Go deeper": replay the last request (mode + image + history — subject to the same fresh-question boundary
  // as retry above) with the depth flag set, so the model expands its answer. It is a follow-up output: main
  // builds its context from the conversation as it is now, never from what the first answer saw.
  const deeper = useCallback((): string => {
    const last = lastReqRef.current
    if (!last) return ''
    return run(
      {
        ...last,
        depth: 'deeper',
        ...(last.context ? { context: { ...last.context, kind: 'followup' } } : {})
      },
      'deeper'
    )
  }, [run])

  const currentId = useCallback((): string | null => idRef.current || null, [])

  // Memoized so consumers (App.tsx passes this whole object around as a dependency) only see a new
  // identity when the answer itself actually changes — run/fail/retry/deeper/cancel/clear are already
  // useCallback-stable, so without this the returned object was a fresh literal on every render.
  return useMemo(
    () => ({ answer, run, currentId, fail, retry, deeper, cancel, clear }),
    [answer, run, currentId, fail, retry, deeper, cancel, clear]
  )
}

/** Bound a boot IPC so a hung invoke (never settles) advances retries instead of spinning forever. */
export const BOOT_IPC_TIMEOUT_MS = 2000
/** Wall-clock budget for first-paint getSettings/authStatus before surfacing bootError. */
export const BOOT_DEADLINE_MS = 15_000
/** FITO-185-X: show Reload on the Loading strip after this wait — never spin with zero escape. */
export const BOOT_SOFT_RETRY_MS = 5_000

export function withBootIpcTimeout<T>(promise: Promise<T>, label: string, ms = BOOT_IPC_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (err) => {
        clearTimeout(timer)
        reject(err)
      }
    )
  })
}

export function useSettings(): {
  settings: PublicSettings | null
  bootError: string | null
  refresh: () => Promise<void>
  patch: (p: SettingsPatch) => Promise<PublicSettings>
  saveKey: (provider: ProviderId, k: string) => Promise<void>
  recoverEncryptedProfile: () => Promise<ProfileRecoveryResult>
  clearKey: (provider: ProviderId) => Promise<void>
  testKey: (provider: ProviderId, k: string) => Promise<TestKeyResponse>
} {
  const [settings, setSettings] = useState<PublicSettings | null>(null)
  // Non-null once the first-paint load has exhausted its retries without ever getting settings back —
  // the app then shows an actionable "couldn't start" card instead of the "Starting Métis…" strip
  // spinning forever (a persistent getSettings failure: broken preload, unreadable settings, etc.).
  const [bootError, setBootError] = useState<string | null>(null)
  const refresh = useCallback(async () => {
    // Swallow post-boot refresh failures (focus/poll): a transient reject must not surface as an
    // unhandled rejection, and the next trigger retries. The boot load below owns first-paint recovery.
    try {
      setSettings(await window.toto.getSettings())
      // A later focus-refresh that succeeds means settings ARE reachable again — clear a stale
      // bootError from the earlier retry-exhausted boot failure so the "couldn't start" card doesn't
      // linger once the underlying problem (e.g. a transient disk/IPC hiccup) has resolved itself.
      setBootError(null)
    } catch (e) {
      console.error('[settings] refresh failed', e)
    }
  }, [])
  useEffect(() => {
    // First-paint load with retry. getSettings() can reject before the main-process handler is
    // registered (boot-order race) or on a transient decrypt hiccup; the app renders only the
    // "Starting Métis…" strip until `settings` is non-null, and the overlay is usually already
    // focused so the focus-refetch below never fires — without a retry a single boot reject strands
    // the app on that strip indefinitely. Retry with backoff until it resolves.
    // FITO-185-G-TIMEOUT: also bound each invoke (~2s) so a HUNG IPC (never settles) advances
    // retries, and stop by 15s wall so bootError surfaces instead of spinning forever.
    let cancelled = false
    const deadline = Date.now() + BOOT_DEADLINE_MS
    void (async () => {
      for (let attempt = 0; !cancelled; attempt++) {
        try {
          const s = await withBootIpcTimeout(window.toto.getSettings(), 'getSettings')
          if (!cancelled) {
            setSettings(s)
            setBootError(null)
          }
          return
        } catch (e) {
          if (attempt >= 20 || Date.now() >= deadline) {
            console.error('[boot] getSettings failed after retries; app cannot start', e)
            if (!cancelled) setBootError(e instanceof Error ? e.message : String(e))
            return
          }
          const wait = Math.min(150 * (attempt + 1), 1500, Math.max(0, deadline - Date.now()))
          await new Promise((r) => setTimeout(r, wait))
        }
      }
    })()
    // Refetch on focus so settings changed by the MAIN process (e.g. the Dust CLI auto-connect / token
    // refresh on launch) surface in the UI without the user having to do anything.
    const onFocus = (): void => void refresh()
    window.addEventListener('focus', onFocus)
    const unsubscribe = window.toto.onSettingsChanged(onFocus)
    return () => {
      cancelled = true
      window.removeEventListener('focus', onFocus)
      unsubscribe()
    }
  }, [refresh])
  const patch = useCallback(async (p: Partial<PublicSettings>) => {
    const next = await window.toto.setSettings(p)
    setSettings(next)
    return next
  }, [])
  const saveKey = useCallback(
    async (provider: ProviderId, k: string) => {
      await window.toto.setApiKey(provider, k)
      await refresh()
    },
    [refresh]
  )
  const recoverEncryptedProfile = useCallback(async (): Promise<ProfileRecoveryResult> => {
    const result = await window.toto.recoverEncryptedProfile()
    if (result.ok) await refresh()
    return result
  }, [refresh])
  const clearKey = useCallback(
    async (provider: ProviderId) => {
      await window.toto.clearApiKey(provider)
      await refresh()
    },
    [refresh]
  )
  const testKey = useCallback(async (provider: ProviderId, k: string) => {
    return window.toto.testApiKey(provider, k)
  }, [])
  return useMemo(
    () => ({ settings, bootError, refresh, patch, saveKey, recoverEncryptedProfile, clearKey, testKey }),
    [settings, bootError, refresh, patch, saveKey, recoverEncryptedProfile, clearKey, testKey]
  )
}

/** How often the renderer re-polls auth status while the app is open.
 *
 * main/auth.ts silently revalidates the MSAL session every REVALIDATE_INTERVAL_MS (30 min) and can drop
 * a revoked session at any time — but that happens in the main process, with no push channel to the
 * renderer. Without a poll here, useAuth()'s status is fetched once at mount and goes stale: the UI keeps
 * showing "signed in" long after requireAuth() has flipped to false in main, so the user only discovers
 * they were signed out when some unrelated privileged action fails. Polling (plus an immediate refresh on
 * focus, for the fast path) keeps SignInWall/Settings honest without needing an IPC push mechanism.
 */
export const AUTH_POLL_MS = 5 * 60 * 1000 // 5 min — well under the 30 min main-process sweep

type AuthRefreshEnv = {
  window: Pick<Window, 'addEventListener' | 'removeEventListener'>
}

/** Keep auth status live while the app is open (mirrors startPermissionRefreshLoop's shape/rationale). */
export function startAuthRefreshLoop(refresh: () => void, env: AuthRefreshEnv = { window }): () => void {
  refresh()
  const onFocus = (): void => refresh()
  const interval = setInterval(refresh, AUTH_POLL_MS)
  env.window.addEventListener('focus', onFocus)
  return () => {
    clearInterval(interval)
    env.window.removeEventListener('focus', onFocus)
  }
}

export function useAuth(): {
  status: AuthStatus | null
  bootError: string | null
  signIn: () => Promise<SignInResult>
  signOut: () => Promise<void>
  refresh: () => Promise<void>
} {
  const [status, setStatus] = useState<AuthStatus | null>(null)
  const [bootError, setBootError] = useState<string | null>(null)
  const refresh = useCallback(async () => {
    // Swallow post-boot poll/focus failures; the boot loader below owns first-paint recovery.
    try {
      setStatus(await window.toto.authStatus())
      // A later successful retry means the onboarding finish gate can safely reopen; otherwise an
      // old timeout leaves the recovery screen stuck even though main is answering again.
      setBootError(null)
    } catch (e) {
      console.error('[auth] refresh failed', e)
    }
  }, [])
  useEffect(() => {
    // First-paint load with retry. authStatus() can reject before the main handler is registered
    // (boot-order race); the ongoing poll only re-fires every AUTH_POLL_MS (5 min), so a single boot
    // reject would strand the app on the "Starting Métis…" strip (which waits for auth.status != null)
    // for minutes. Retry fast until it resolves, then hand off to the poll loop for freshness.
    // FITO-185-G-TIMEOUT: race each invoke (~2s) + 15s wall so a hung authStatus cannot strand boot.
    let cancelled = false
    const deadline = Date.now() + BOOT_DEADLINE_MS
    void (async () => {
      for (let attempt = 0; !cancelled; attempt++) {
        try {
          const st = await withBootIpcTimeout(window.toto.authStatus(), 'authStatus')
          if (!cancelled) {
            setStatus(st)
            setBootError(null)
          }
          return
        } catch (e) {
          if (attempt >= 20 || Date.now() >= deadline) {
            console.error('[boot] authStatus failed after retries', e)
            if (!cancelled) setBootError(e instanceof Error ? e.message : String(e))
            return
          }
          const wait = Math.min(150 * (attempt + 1), 1500, Math.max(0, deadline - Date.now()))
          await new Promise((r) => setTimeout(r, wait))
        }
      }
    })()
    const stop = startAuthRefreshLoop(() => void refresh())
    return () => {
      cancelled = true
      stop()
    }
  }, [refresh])
  const signIn = useCallback(async () => {
    const r = await signInUntilSessionVisible({
      signIn: () => window.toto.signIn(),
      status: () => window.toto.authStatus(),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      now: () => Date.now()
    })
    await refresh()
    return r
  }, [refresh])
  const signOut = useCallback(async () => {
    await window.toto.signOut()
    await refresh()
  }, [refresh])
  return useMemo(() => ({ status, bootError, signIn, signOut, refresh }), [status, bootError, signIn, signOut, refresh])
}

export const PERMISSIONS_POLL_MS = 1000

/** Settings permission dots. One second while shown, paused while the document is hidden. */
export function startPermissionRefreshLoop(
  refresh: () => void,
  env: PermissionRefreshEnv = { window, document }
): () => void {
  return runPermissionRefresh(refresh, env, PERMISSIONS_POLL_MS)
}

export function usePermissions(): {
  permissions: PlatformPermissions | null
  refresh: () => Promise<void>
} {
  const [permissions, setPermissions] = useState<PlatformPermissions | null>(null)
  const generation = useRef(0)
  const refresh = useCallback(async () => {
    const ticket = ++generation.current
    const next = await window.toto.getPermissions()
    setPermissions((prev) => applyPermissionPoll(prev, next, ticket, generation.current))
  }, [])
  useEffect(() => {
    return startPermissionRefreshLoop(() => void refresh())
  }, [refresh])
  return useMemo(() => ({ permissions, refresh }), [permissions, refresh])
}
