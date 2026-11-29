import { useEffect, useId, useMemo, useRef, useState, memo, type ReactNode } from 'react'
import {
  Image,
  CornerDownLeft,
  X,
  Eye,
  EyeOff,
  ChevronUp,
  ChevronDown,
  ChevronLeft,
  AudioLines,
  LayoutGrid,
  FileText,
  Pause,
  Play,
  Square,
  Brain,
  FileSearch
} from 'lucide-react'
import { MantuMark } from './MantuMark'
import { ModePicker } from './ModePicker'
import { InlineOrb } from './AgentStatus'
import { modeLabel, type ConversationMode, type CustomMode } from '@shared/ipc'
import { formatScreenFreshness } from '@shared/perception'
import { accelLabel } from '../lib/keys'
import type { CaptureDegraded, CaptureHealth, RecognizerStatus } from '../lib/listen'
import { CaptureRightFix, useAudioDeviceCounts } from './CaptureRightRow'
import { listenToolVisibleHint, START_LISTENING_LABEL } from '../lib/listen-tool-hint'
import {
  askPlaceholder,
  blankAskNotice,
  captureControlHint,
  captureReaderHint,
  thinkingControlHint,
  type AskReadiness,
  type ScreenReader
} from '../lib/ask-placeholder'
import { END_MEETING_LABEL } from '@shared/meeting-labels'
import { SCREEN_SHARE_HIDE_UNAVAILABLE } from '@shared/screen-share-visibility'
import { ObsidianOrb } from './ObsidianOrb'
import { JarvisOrbButton } from './JarvisOrbButton'
import { MarkMomentButton } from './MarkMomentButton'
import { BAR_MARK_SIZE_PX, type OrbMood } from '../lib/bar-pill-orb'
import { overlayUsesJarvisOrb, type OverlayOrbStyle } from '@shared/overlay-orb'

/** Single source of truth for toolbar icon stroke — prevents per-icon drift. */
const ICON_STROKE = 1.85

import { answerBodyMaxHeight } from '../lib/bar-answer-height'

export { answerBodyMaxHeight }

function clock(s: number): string {
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const r = s % 60
  if (h > 0) return `${h}:${m.toString().padStart(2, '0')}:${r.toString().padStart(2, '0')}`
  return `${m}:${r.toString().padStart(2, '0')}`
}

/** Owns its own 1 Hz tick — previously `seconds` lived in App's top-level state and ticked the WHOLE App
 *  tree (including Bar's full ~500-line JSX and whichever body was mounted) once a second for the entire
 *  meeting. Isolating the interval here means the tick only ever re-renders this one <span>. Derives
 *  elapsed time from `startedAt` (a wall-clock timestamp) rather than counting up itself, so it can never
 *  drift from the real meeting duration even if a render is skipped/delayed.
 *
 *  Pause time is supplied by the meeting owner, so parking/remounting this clock cannot erase it. */
export const ElapsedClock = memo(function ElapsedClock({
  startedAt,
  paused,
  pausedMs,
  pausedAt
}: {
  startedAt: number
  paused: boolean
  pausedMs: number
  pausedAt: number | null
}): JSX.Element {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (paused) return
    setNow(Date.now())
    const iv = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(iv)
  }, [paused, startedAt])
  const elapsedUntil = paused && pausedAt !== null ? pausedAt : now
  const seconds = Math.max(0, Math.floor((elapsedUntil - startedAt - pausedMs) / 1000))
  return (
    <span
      className={[
        'inline-block min-w-[5ch] tabular-nums text-[12px] font-medium',
        paused ? 'text-[color:var(--color-ink-3)]' : 'text-[color:var(--color-danger)]'
      ].join(' ')}
    >
      {clock(seconds)}
    </span>
  )
})

/** A capture this old is no longer "fresh" enough to vouch for — past this, the chip hides itself
 *  rather than sit there reading "Seen 300s ago" for the rest of the meeting. */
const SCREEN_FRESHNESS_MAX_AGE_MS = 60_000

/** Screen-capture freshness chip ("Seen 0.3s ago") — owns its own 500ms tick, same pattern as
 *  ElapsedClock above. Previously this ticked via App-level state (setInterval + setState in App.tsx),
 *  which re-rendered the ENTIRE App tree (including Bar's ~500-line JSX and whichever body was mounted)
 *  every half second for as long as a screen-grounded answer was showing. Isolating the tick here means
 *  it only ever re-renders this one chip. Renders nothing when capturedAt is null/undefined (no
 *  screen-grounded answer active right now) OR once the capture has aged past SCREEN_FRESHNESS_MAX_AGE_MS
 *  — it reappears the instant a NEW capture lands, since `stale` is re-derived from the fresh capturedAt
 *  prop + Date.now() on every render, not counted up independently. */
const ScreenFreshnessChip = memo(function ScreenFreshnessChip({
  capturedAt
}: {
  capturedAt?: number | null
}): JSX.Element | null {
  const [, setTick] = useState(0)
  const stale = capturedAt == null || Date.now() - capturedAt > SCREEN_FRESHNESS_MAX_AGE_MS
  useEffect(() => {
    if (capturedAt == null) return
    // Once stale, further ticking would only ever re-confirm "still nothing to show" — the chip is
    // already unmounted below — so the interval stops here instead of ticking uselessly for the rest
    // of the meeting. A fresh capturedAt (new capture) re-runs this effect and starts a new interval.
    if (stale) return
    const iv = setInterval(() => setTick((t) => t + 1), 500)
    return () => clearInterval(iv)
  }, [capturedAt, stale])
  if (stale) return null
  return (
    <span className="flex flex-none items-center gap-1 rounded-full bg-white/[0.05] px-2 py-0.5 text-[11px] text-[color:var(--color-ink-2)]">
      <span className="h-[6px] w-[6px] rounded-full bg-[var(--color-accent)]" />
      <Eye size={11} strokeWidth={ICON_STROKE} />
      {/* tabular-nums + a min-width reserve enough stable space for the widest state ("Seen 0.3s ago") so
          the once-a-second re-render (now/0.3s/59s ago, etc.) never nudges this chip's width and causes
          the toolbar around it to micro-reflow. */}
      <span className="inline-block min-w-[13ch] tabular-nums">{formatScreenFreshness(capturedAt)}</span>
    </span>
  )
})

export interface BarProps {
  value: string
  /** Onboarding demo only: the box shows its text but cannot be edited. */
  readOnlyInput?: boolean
  onChange: (v: string) => void
  onSubmit: () => void
  onStop: () => void
  busy: boolean
  listening: boolean
  /** Which side Listen uses. Omitted means both, the saved default. */
  audioSource?: 'mic' | 'system' | 'both'
  onToggleListen: () => void
  /** True while a listening session is suspended mid-meeting (audio capture paused, nothing torn down). */
  paused: boolean
  /** Non-null while a requested capture side isn't being heard (mic-only / no-mic session) — flips the
   *  "Heard live" chip to an amber "Mic only"/"No mic" state so the degradation stays visible in the
   *  persistent chrome instead of only inside the (collapsible) Copilot body. See lib/listen.ts. */
  captureDegraded?: CaptureDegraded | null
  /** Safe live microphone status from the actual meeting capture track, not the Settings preflight meter. */
  captureHealth?: CaptureHealth | null
  /** Low-priority cue after bounded connected-mic silence; capture degradation always takes precedence. */
  noSpeechWarning?: boolean
  /** Renderer-local actual recognizer/model and safe language mode. */
  recognizerStatus?: RecognizerStatus | null
  /** Pause suspends capture without ending the meeting; Stop (onToggleListen) ends it. Distinct actions. */
  onTogglePause: () => void
  onCapture: () => void
  capturing: boolean
  /** The LIVE, resolved screen-capture accelerator (settings.shortcuts.capture, or the shipped default), passed down from App so the Capture tooltip never shows a stale/hardcoded binding once the user rebinds or clears it in Settings → Shortcuts. */
  captureAccel: string
  onSettings: () => void
  onHistory: () => void
  /** Collapse the widget down to the floating control mini-pill. Bar layout only. */
  onMinimize: () => void
  /** Hide and Island must not show minimize-to-circle. Default true for isolated Bar tests. */
  canMinimize?: boolean
  /** Color language for the docked Bar circle. Idle purple unless a live signal is on the bar. */
  orbMood?: OrbMood
  /** Bar rest look. Circle rest minimizes. The docked circle is always Jarvis particles. */
  orbStyle?: OverlayOrbStyle
  /** When true, the Métis window is hidden from screen capture & sharing (contentProtection). The
   *  eye button toggles this. Separate from Private View (whether Métis captures the user's screen). */
  stealth: boolean
  onToggleStealth: () => void
  /** True when IT has locked `contentProtection` (Settings' managedKeys) — the Private-view icon renders
   *  inert (disabled + a "managed" tooltip) instead of a click that silently does nothing. */
  stealthLocked?: boolean
  /** False on Linux, where the window cannot be excluded from a screen share. Defaults to supported. */
  screenShareHideSupported?: boolean
  /** Wall-clock start time of the current meeting (Date.now() at startListen) — ElapsedClock derives the
   *  ticking display from this instead of App owning a 1 Hz `seconds` counter. Ignored while !listening. */
  startedAt: number
  /** Paused duration and current pause boundary owned by the meeting, surviving dock remounts. */
  pausedMs?: number
  pausedAt?: number | null
  panelOpen: boolean
  onTogglePanel: () => void
  /** False when there's no answer/history/settings content behind the bar for the chevron to reveal —
   *  disables it instead of leaving a click that visibly does nothing. */
  canTogglePanel: boolean
  focusSignal: number
  /** Active conversation mode. The grid icon opens an in-bar popover (ModePicker) to switch directly. */
  mode: ConversationMode
  onSetMode: (m: ConversationMode) => void
  /** The answer/copilot body. When present the bar EXPANDS into one surface: big input on top, this body
   *  in the middle, and the toolbar drops to the bottom — no separate panel underneath. */
  body?: ReactNode
  /** An answer/suggestion is open (drives back-arrow, header separator, follow-up placeholder). */
  hasAnswer?: boolean
  /** When set, a ← button appears at the far left of the input row when an answer is open. */
  onBack?: () => void
  /** When set (non-null), renders the screen-freshness chip (purple dot + Eye + "Seen Ns ago") near the
   *  input — the raw capture timestamp; ScreenFreshnessChip owns formatting + its own 500ms tick. */
  screenCapturedAt?: number | null
  /** Needed to resolve a custom mode id to its display label. */
  customModes?: CustomMode[]
  /** When listening, the right column shows a "Transcript" button calling this instead of "History". */
  onTranscript?: () => void
  /** Whether the live transcript panel is currently shown, so the button label reads Hide vs Show. */
  transcriptShown?: boolean
  /** When true, calling prewarmCapture() on input focus is permitted (pass visionReady && screenAsk). */
  canPrewarm?: boolean
  /** Deep-thinking toggle (settings.thinkingMode === 'always') — forces every answer to the deepest model. */
  thinkingOn?: boolean
  onToggleThinking?: () => void
  /** Spotlight Ref — checks a dedicated Dust agent for sales references on the current use case. */
  onSpotlightRef?: () => void
  /** True only when the Spotlight Ref Dust agent is configured. The control stays visible when false
   *  so the feature remains discoverable; its label and existing unavailable path explain setup. */
  spotlightReady?: boolean
  /** The Ask box invitation. App supplies it so a missing AI says so before the person types. */
  askPlaceholder?: string
  /** Whether an answer can be sent. Deep thinking says it is waiting when one cannot. Capture does not. */
  askReadiness?: AskReadiness
  /** True when Private View is hiding the screen from Métis. */
  privateView?: boolean
  /** On-device screen reader. Off: this computer cannot read the screen, and Dust is not a substitute. */
  screenReader?: ScreenReader
}

/** A centered toolbar icon: muted by default, accent-2 when active, danger when flagged.
 *  rainbow: wraps the button in the same spinning conic-gradient ring used for the busy/stealth states —
 *  for a toggle whose "on" state should read as unmistakably distinct (e.g. Deep thinking).
 *  Tooltip is a custom instant label (Cluely-style — appears immediately on hover, no OS delay) rather
 *  than the native `title` attribute; `aria-label` keeps it accessible to screen readers. */
function IconTool({
  title,
  hint,
  onClick,
  onMouseEnter,
  onMouseDown,
  active,
  danger,
  rainbow,
  cyanIdle,
  ariaHasPopup,
  ariaExpanded,
  edgeRight,
  edgeLeft,
  disabled,
  onBlocked,
  meetingStart,
  ariaPressed,
  children
}: {
  title: string
  /** Hover text when it should say more than the button name. */
  hint?: string
  onClick: () => void
  /** Optional hover hook — used by the Capture tool to pre-warm the OS capture pipeline at the one
   *  moment screen intent is actually signalled (MQA-236: never on text-input focus). */
  onMouseEnter?: () => void
  /** Optional press hook — re-arms capture prewarm so a click >TTL after hover still shares the
   *  in-flight single-flight capture instead of paying a cold desktopCapturer round trip. */
  onMouseDown?: () => void
  active?: boolean
  danger?: boolean
  rainbow?: boolean
  // Idle (not-yet-active) color is cyan instead of the shared muted tone — used for the Listen button
  // so "start recording" reads as a distinct, inviting action rather than a neutral toggle.
  cyanIdle?: boolean
  // Set on tools that open a popover/menu (e.g. Mode), so screen readers announce the disclosure state.
  ariaHasPopup?: boolean
  ariaExpanded?: boolean
  // Set on tools that sit close to the widget's right edge, so the tooltip anchors from its right side
  // instead of centering off the trigger (which would otherwise get clipped by the widget's overflow:hidden).
  edgeRight?: boolean
  // Set on tools that sit close to the widget's left edge (e.g. Mode, whose label is user-authored and
  // can run long), so the tooltip anchors from its left side and grows rightward instead of centering
  // off the trigger and getting clipped by the widget's overflow:hidden on the opposite side.
  edgeLeft?: boolean
  // Locked or unavailable. Native `disabled` keeps the control from doing the action. `onBlocked` is a
  // click on top of that control so the reason is a visible sentence, not only the hover tooltip.
  disabled?: boolean
  onBlocked?: () => void
  meetingStart?: boolean
  /** Pressed state for a two-state control. The screen-share eye uses this: off stays in the share. */
  ariaPressed?: boolean
  children: ReactNode
}): JSX.Element {
  const hintId = useId()
  const described = hint != null && hint !== title
  return (
    <div className="group relative inline-flex">
      <button
        type="button"
        aria-label={title}
        aria-describedby={described ? hintId : undefined}
        aria-haspopup={ariaHasPopup ? 'menu' : undefined}
        aria-expanded={ariaExpanded}
        aria-pressed={ariaPressed}
        disabled={disabled}
        data-metis-meeting-start={meetingStart ? '' : undefined}
        onClick={onClick}
        onMouseEnter={onMouseEnter}
        onMouseDown={onMouseDown}
        className={[
          'no-drag focus-ring peer grid place-items-center rounded-[10px] p-1 transition-colors duration-[var(--duration-hover)] active:scale-[0.92]',
          rainbow ? 'rainbow-ring' : '',
          disabled ? 'cursor-not-allowed opacity-40' : '',
          danger && active
            ? 'text-[color:var(--color-danger)]'
            : active
              ? 'text-[color:var(--color-accent-2)]'
              : cyanIdle
                ? 'text-[color:var(--color-cyan)] hover:brightness-110'
                : 'text-[color:var(--color-ink-3)] hover:text-[color:var(--color-ink)]'
        ].join(' ')}
      >
        {children}
      </button>
      {disabled && onBlocked ? (
        <button
          type="button"
          data-blocked-control={title}
          aria-hidden="true"
          tabIndex={-1}
          className="absolute inset-0 z-10 cursor-not-allowed"
          onClick={onBlocked}
        />
      ) : null}
      {/* Toolbar row sits directly under the input row with only a hairline border between them (no
          reserved gap) — a negative offset large enough to clear the input row's placeholder text would
          push the tooltip above the widget's own top edge, where the window (hugged tight to content)
          would hard-clip it. Anchoring just below the icon's own top instead keeps the tooltip fully
          on-screen and clear of "Ask anything…" above, at the cost of a couple of px tucked over the
          icon's own padding — invisible in practice since the cursor is already on the icon on hover. */}
      <span
        id={described ? hintId : undefined}
        className={[
          'pointer-events-none absolute top-1.5 z-20 -translate-y-full whitespace-nowrap rounded-lg bg-black/90 px-2.5 py-0.5 text-[11px] font-medium text-white opacity-0 shadow-lg transition-opacity duration-150 group-hover:opacity-100 peer-focus-visible:opacity-100',
          edgeRight ? 'right-0' : edgeLeft ? 'left-0' : 'left-1/2 -translate-x-1/2'
        ].join(' ')}
      >
        {hint ?? title}
      </span>
    </div>
  )
}

export const Bar = memo(function Bar(props: BarProps): JSX.Element {
  const inputRef = useRef<HTMLInputElement>(null)
  const audioDevices = useAudioDeviceCounts()
  const listenHint = listenToolVisibleHint(
    props.listening,
    audioDevices == null ? null : audioDevices.input,
    props.audioSource ?? 'both',
    audioDevices
  )
  const listenBlocked = !props.listening && listenHint !== START_LISTENING_LABEL
  const captureBlockedReason =
    props.screenReader === 'off'
      ? captureReaderHint('off')
      : props.privateView
        ? captureControlHint({ accelLabel: '', privateView: true, screenReader: props.screenReader })
        : undefined

  useEffect(() => {
    if (props.focusSignal > 0) inputRef.current?.focus()
  }, [props.focusSignal])

  // Mode popover (Cluely-style: click the grid icon, pick a mode right there — no Settings redirect).
  // Two refs because the popover itself renders as a SIBLING of the icon (see below — escaping
  // .aw-widget's overflow:hidden) — outside-click must not close it while a click lands in either.
  const [modeOpen, setModeOpen] = useState(false)
  const modeRef = useRef<HTMLDivElement>(null)
  const modePopoverRef = useRef<HTMLDivElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!modeOpen) return
    const onDown = (e: MouseEvent): void => {
      const t = e.target as Node
      if (modeRef.current?.contains(t)) return
      if (modePopoverRef.current?.contains(t)) return
      setModeOpen(false)
      modeRef.current?.querySelector('button')?.focus()
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        // Stop this Escape from reaching App.tsx's window-level handler, which would otherwise also
        // collapse/hide the overlay on top of closing this popover.
        e.stopPropagation()
        setModeOpen(false)
        modeRef.current?.querySelector('button')?.focus()
        return
      }
      // Trap Tab within the open popover (WCAG 2.4.3): a keyboard-only user tabbing off the last item
      // would otherwise land on the page behind the menu. Wrap first↔last while it's open.
      if (e.key === 'Tab') {
        const pop = modePopoverRef.current
        if (!pop) return
        const focusables = Array.from(
          pop.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])'
          )
        )
        if (!focusables.length) return
        const first = focusables[0]
        const last = focusables[focusables.length - 1]
        const active = document.activeElement as HTMLElement | null
        if (e.shiftKey) {
          if (active === first || !pop.contains(active)) {
            e.preventDefault()
            last.focus()
          }
        } else if (active === last || !pop.contains(active)) {
          e.preventDefault()
          first.focus()
        }
      }
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [modeOpen])

  // Move focus into the popover the moment it opens, so Tab order and screen-reader focus start
  // inside the menu instead of staying stranded on the trigger.
  useEffect(() => {
    if (!modeOpen) return
    modePopoverRef.current?.querySelector('button')?.focus()
  }, [modeOpen])

  // When a body is present the bar EXPANDS into one surface (big input → body → toolbar at the bottom).
  const expanded = !!props.body
  const hasAnswer = props.hasAnswer ?? expanded
  const [blockedNote, setBlockedNote] = useState<string | null>(null)
  useEffect(() => {
    if (!blockedNote) return
    const timer = setTimeout(() => setBlockedNote(null), 4200)
    return () => clearTimeout(timer)
  }, [blockedNote])
  const askBlockedReason =
    props.value.trim() || props.listening
      ? undefined
      : props.screenReader === 'off' || props.privateView
        ? blankAskNotice({
            ocrAvailable: props.screenReader === 'off' ? false : true,
            screenAsk: !props.privateView,
            visionAvailable: true
          })
        : undefined

  // Row 1 and the toolbar row are memoized ELEMENTS: `body` gets a fresh reference on every RAF-batched
  // stream flush (up to 60/sec while an answer streams), which defeats Bar's outer memo — without these,
  // every flush rebuilt and reconciled ~50 chrome elements (9 IconTools, input, pills) whose state never
  // changes mid-stream. Stable element identity here makes React bail out of both subtrees, so a flush
  // only reconciles the body slot. Same isolation philosophy as ScreenFreshnessChip/ElapsedClock above.
  const inputRow = useMemo(
    () => (
      <div
        className={[
          'flex items-center gap-3 px-5', // no padding/size tween: each frame would resize the window (C32)
          expanded ? 'border-b border-[var(--color-hair-soft)]' : ''
        ].join(' ')}
        style={{ paddingTop: expanded ? 11 : 5, paddingBottom: expanded ? 11 : 5 }}
      >
        {/* Back arrow — far left of the input row when an answer is open and onBack is provided */}
        {hasAnswer && props.onBack && (
          <button
            type="button"
            title="Back"
            aria-label="Back"
            onClick={props.onBack}
            className="no-drag focus-ring flex-none grid place-items-center rounded-[10px] p-1 text-[color:var(--color-ink-3)] transition-colors duration-[var(--duration-hover)] hover:text-[color:var(--color-ink)]"
          >
            <ChevronLeft size={18} strokeWidth={ICON_STROKE} />
          </button>
        )}

        {/* Screen-freshness chip (e.g. 'Seen 0.3s ago') — real screen-capture age; ticks itself every
              500ms (see ScreenFreshnessChip above) so it never reads stale. */}
        <ScreenFreshnessChip capturedAt={props.screenCapturedAt} />

        {/* "Heard live" chip — sibling of the screen-freshness chip above (same pill styling), driven
              directly by the real listening state (props.listening, sourced from useListen()'s live audio
              pipeline) rather than a separate signal. Kept as its own chip instead of merged into
              contextLabel because the two facts are independent: a screen can be stale while audio is
              live, or vice versa — a single chip could only ever show one of them at a time. */}
        {props.listening && (
          <span
            // Degraded capture (mic-only / no-mic) turns the chip amber with the honest label — the
            // deliberate no-live-banner design stays (nothing new appears, nothing interrupts), but the
            // one piece of persistent chrome that said "Heard live" stops claiming a side it isn't
            // capturing. Tooltip carries the full platform-aware cause + fix (e.g. Screen Recording).
            title={
              !props.paused
                ? [
                    props.captureDegraded?.note ?? null,
                    props.captureHealth
                      ? `Live microphone: ${props.captureHealth.selectionOutcome}; input ${props.captureHealth.inputSampleRate ?? 'unknown'} Hz, ${props.captureHealth.inputChannelCount ?? 'unknown'} channel(s) → 16 kHz processing. Settings meter is preflight only.`
                      : null,
                    props.recognizerStatus
                      ? `Transcription: ${props.recognizerStatus.model ?? `${props.recognizerStatus.engine} starting`}; language ${props.recognizerStatus.languageMode}${props.recognizerStatus.language ? ` (${props.recognizerStatus.language})` : ''}${props.recognizerStatus.requestedLanguage ? `; requested (${props.recognizerStatus.requestedLanguage})` : ''}.`
                      : null
                  ]
                    .filter(Boolean)
                    .join(' ') || undefined
                : undefined
            }
            className={[
              'flex flex-none items-center gap-1 rounded-full bg-white/[0.05] px-2 py-0.5 text-[11px]',
              !props.paused &&
              (props.captureDegraded ||
                props.noSpeechWarning ||
                props.captureHealth?.selectionOutcome === 'fallback-default' ||
                props.captureHealth?.selectionOutcome === 'unavailable')
                ? 'text-[color:var(--color-warn)]'
                : 'text-[color:var(--color-ink-2)]'
            ].join(' ')}
          >
            {props.paused ? (
              <>
                <Pause size={11} strokeWidth={ICON_STROKE} className="text-[color:var(--color-warn)]" />
                Paused
              </>
            ) : props.captureDegraded ? (
              <>
                <span className="h-[6px] w-[6px] rounded-full bg-[color:var(--color-warn)]" />
                <AudioLines size={11} strokeWidth={ICON_STROKE} />
                {props.captureDegraded.side === 'them' ? 'Mic only' : 'No mic'}
                {props.captureDegraded.permission && <CaptureRightFix right="meetingAudio" />}
              </>
            ) : props.captureHealth?.selectionOutcome === 'unavailable' ? (
              <>
                <span className="h-[6px] w-[6px] rounded-full bg-[color:var(--color-warn)]" />
                <AudioLines size={11} strokeWidth={ICON_STROKE} />
                No mic
              </>
            ) : props.noSpeechWarning ? (
              <>
                <span className="h-[6px] w-[6px] rounded-full bg-[color:var(--color-warn)]" />
                <AudioLines size={11} strokeWidth={ICON_STROKE} />
                No speech detected
              </>
            ) : props.captureHealth?.selectionOutcome === 'fallback-default' ? (
              <>
                <span className="h-[6px] w-[6px] rounded-full bg-[color:var(--color-warn)]" />
                <AudioLines size={11} strokeWidth={ICON_STROKE} />
                Mic fallback
              </>
            ) : (
              <>
                <span className="h-[6px] w-[6px] rounded-full bg-[var(--color-danger)]" />
                <AudioLines size={11} strokeWidth={ICON_STROKE} />
                Heard live
              </>
            )}
          </span>
        )}

        <input
          ref={inputRef}
          value={props.value}
          readOnly={props.readOnlyInput}
          aria-readonly={props.readOnlyInput || undefined}
          onChange={(e) => props.onChange(e.target.value)}
          // MQA-236: focusing the box to TYPE must not touch the screen (prewarmCapture() takes a real frame); the warm rides hovering the Capture button, the one place screen intent is signalled before the click.
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
              e.preventDefault()
              if (!e.repeat) props.onSubmit() // held Return asks once; its repeat would resend the empty box
            }
          }}
          placeholder={
            props.askPlaceholder ??
            askPlaceholder({ listening: props.listening, hasAnswer, readiness: 'ready' })
          }
          spellCheck={false}
          aria-label="Ask Métis anything"
          className={[
            // Brighter tier + a drop-shadow on the placeholder (same fix already applied to the
            // QuickActions hint) — "Ask anything…" pops clearly over any desktop, light or dark.
            'no-drag focus-ring font-body min-w-0 flex-1 bg-transparent tracking-[-0.01em] text-[color:var(--color-ink)] placeholder:text-[color:var(--color-ink-2)] placeholder:[text-shadow:0_1px_3px_rgba(0,0,0,0.65)] caret-[var(--color-accent-2)]',
            expanded ? 'text-[18px] font-[450]' : 'text-[15px] font-[450]'
          ].join(' ')}
        />

        {props.busy ? (
          <button
            type="button"
            title={props.listening ? 'Stop & end meeting' : 'Stop'}
            aria-label={props.listening ? 'Stop and end meeting' : 'Stop'}
            // While a meeting is live this is the big, obvious control in the bar — it must end the
            // meeting (same path as the toolbar's rec-dot / Square Stop), not just cancel whatever
            // answer happens to be streaming. Cancelling-only here silently ate the click: the stream
            // stopped, the button reverted to "Ask", and the meeting kept running with no summary.
            // Outside a meeting this button has no "end" concept, so it keeps the plain stream-cancel.
            onClick={props.listening ? props.onToggleListen : props.onStop}
            className="no-drag focus-ring grid h-[38px] w-[46px] place-items-center rounded-[10px] border border-[var(--color-danger)]/30 bg-[var(--color-danger-soft)] text-[color:var(--color-danger)] hover:bg-[var(--color-danger)]/20"
          >
            <X size={18} />
          </button>
        ) : (
          // Hero submit — accent-filled, ~38px. The only aw-fill control in the bar row.
          <span className="relative flex-none">
            <button
              type="button"
              title={`Ask (${accelLabel('Return')})`}
              aria-label="Ask"
              disabled={!!askBlockedReason}
              onClick={() => { inputRef.current?.focus(); props.onSubmit() }}
              className={[
                'aw-fill no-drag focus-ring grid h-[38px] w-[46px] place-items-center rounded-[10px] text-white transition-colors duration-[var(--duration-hover)]',
                askBlockedReason ? 'opacity-40' : ''
              ].join(' ')}
            >
              <CornerDownLeft size={15} strokeWidth={ICON_STROKE} />
            </button>
            {askBlockedReason ? (
              <button
                type="button"
                aria-label={askBlockedReason}
                onClick={() => setBlockedNote(askBlockedReason)}
                className="absolute inset-0 cursor-not-allowed rounded-[10px]"
              />
            ) : null}
          </span>
        )}
      </div>
    ),
    [
      expanded,
      hasAnswer,
      props.onBack,
      props.screenCapturedAt,
      props.listening,
      props.paused,
      props.captureDegraded,
      props.captureHealth,
      props.noSpeechWarning,
      props.recognizerStatus,
      props.value,
      props.onChange,
      props.canPrewarm,
      props.onSubmit,
      props.askPlaceholder,
      askBlockedReason,
      props.busy,
      props.onToggleListen,
      props.onStop
    ]
  )

  const shareHidden = props.screenShareHideSupported !== false && props.stealth
  const thinkingBlocked = props.askReadiness === 'dust' || props.askReadiness === 'connect'
  const thinkingTitle = thinkingControlHint(props.thinkingOn === true, props.askReadiness ?? 'ready')
  const shareHideTitle =
    props.screenShareHideSupported === false
      ? SCREEN_SHARE_HIDE_UNAVAILABLE
      : props.stealthLocked
        ? 'Hidden from screen share: managed by your organization'
        : shareHidden
          ? 'Hidden from screen share. Click to make Métis visible.'
          : 'Visible in screen share. Click to hide Métis.'
  const toolbarRow = useMemo(
    () => (
      <div
        className="aw-toolbar border-t border-[var(--color-hair-soft)]"
        data-bar-toolbar
        data-bar-listening={props.listening ? 'true' : 'false'}
      >
        {/* The Mantu mark IS the logo → opens Settings. Locked circle: Listen chrome
              may expand the Bar, but this M must not flatten, stretch, or clip into a bar. */}
        <button
          type="button"
          title="Settings"
          aria-label="Settings"
          data-bar-mark
          onClick={props.onSettings}
          className="aw-bar-mark no-drag focus-ring"
        >
          <span className="aw-bar-mark__disk aw-mark-glow">
            <MantuMark size={BAR_MARK_SIZE_PX} round />
          </span>
        </button>

        {/* Icon cluster. No dummy 100px spacer — that stole width and collided with the
              right reserved slots at production overlay width. Tools flex in leftover space. */}
        <div className="aw-toolbar__tools" data-bar-tools>
          <IconTool
            title={captureControlHint({
              accelLabel: props.captureAccel ? accelLabel(props.captureAccel) : '',
              readiness: props.askReadiness ?? 'ready',
              privateView: props.privateView,
              screenReader: props.screenReader
            })}
            hint={captureReaderHint(props.screenReader)}
            onClick={props.onCapture}
            disabled={!!captureBlockedReason && !props.capturing}
            onBlocked={
              captureBlockedReason && !props.capturing
                ? () => setBlockedNote(captureBlockedReason)
                : undefined
            }
            onMouseEnter={() => {
              if (!captureBlockedReason && props.canPrewarm) void window.toto.prewarmCapture()
            }}
            onMouseDown={() => {
              if (!captureBlockedReason && props.canPrewarm) void window.toto.prewarmCapture()
            }}
          >
            {props.capturing ? <InlineOrb kind="working" /> : <Image size={19} strokeWidth={ICON_STROKE} />}
          </IconTool>
          {/* Stays visible so users can find it before Dust is set up; the title names the setup needed. */}
          <IconTool
            title={
              props.spotlightReady ? 'Find similar past deals' : 'Find similar past deals · Connect Dust in Settings → AI'
            }
            onClick={() => props.onSpotlightRef?.()}
            disabled={!props.spotlightReady}
            onBlocked={
              props.spotlightReady
                ? undefined
                : () => setBlockedNote('Find similar past deals · Connect Dust in Settings → AI')
            }
          >
            <FileSearch size={19} strokeWidth={ICON_STROKE} />
          </IconTool>
          {/* Mode: click opens the ModePicker popover. It renders OUTSIDE .aw-widget (see its closing tag)
                because the widget has overflow:hidden for the rounded blur backdrop, which would clip it.
                The tooltip shows the CURRENT mode name. */}
          <div ref={modeRef}>
            <IconTool
              title={modeLabel(props.mode, props.customModes)}
              onClick={() => setModeOpen((o) => !o)}
              active={modeOpen}
              ariaHasPopup
              ariaExpanded={modeOpen}
              edgeLeft
            >
              <LayoutGrid size={19} strokeWidth={ICON_STROKE} />
            </IconTool>
          </div>
          {/* Deep thinking: every answer uses the strongest model; the rainbow ring marks "on". */}
          <IconTool
            title={thinkingTitle}
            onClick={() => {
              if (thinkingBlocked) return
              props.onToggleThinking?.()
            }}
            onBlocked={thinkingBlocked ? () => setBlockedNote(thinkingTitle) : undefined}
            active={props.thinkingOn === true && !thinkingBlocked}
            rainbow={props.thinkingOn === true && !thinkingBlocked}
            disabled={thinkingBlocked}
          >
            <Brain size={19} strokeWidth={ICON_STROKE} />
          </IconTool>
          {/* Window visibility on a shared/recorded screen (contentProtection). The eye defaults off:
                onboarding and the bar stay in the share, with no hide rainbow. Pressing it on hides the
                window and lights the control. Separate from Private View (whether Métis captures YOUR
                screen), which lives in Settings → Privacy. */}
          {/* MQA-036: this button toggles contentProtection ("can other people see the Métis overlay in
                a screen share"), NOT privateView ("can Métis see YOUR screen") — two different settings
                keys. It was labelled "Private view", the exact name of the OTHER control in
                Settings → Privacy, and its tooltip showed the inverse state, so a user protecting a live
                screen share clicked it believing it hid something and instead REVEALED the overlay to
                everyone on the call. The label now states what it actually does. */}
          <IconTool
            title={shareHideTitle}
            onClick={props.screenShareHideSupported === false ? () => undefined : props.onToggleStealth}
            onBlocked={
              props.screenShareHideSupported === false || props.stealthLocked
                ? () => setBlockedNote(shareHideTitle)
                : undefined
            }
            active={shareHidden}
            ariaPressed={shareHidden}
            disabled={props.stealthLocked || props.screenShareHideSupported === false}
          >
            {shareHidden ? (
              <EyeOff size={19} strokeWidth={ICON_STROKE} />
            ) : (
              <Eye size={19} strokeWidth={ICON_STROKE} />
            )}
          </IconTool>
          <span className="h-5 w-px bg-[var(--color-hair-soft)]" />
          <IconTool
            title={props.listening ? END_MEETING_LABEL : START_LISTENING_LABEL}
            hint={listenHint}
            onClick={props.onToggleListen}
            onBlocked={listenBlocked ? () => setBlockedNote(listenHint) : undefined}
            disabled={listenBlocked}
            active={props.listening}
            danger
            cyanIdle
            meetingStart={!props.listening}
          >
            {props.listening ? (
              <span
                className={[
                  'h-[12px] w-[12px] rounded-full rec-dot',
                  props.paused
                    ? 'bg-[color:var(--color-ink-3)] [animation-play-state:paused]'
                    : 'bg-[var(--color-danger)] shadow-[0_0_8px_var(--color-danger)]'
                ].join(' ')}
              />
            ) : (
              <AudioLines size={19} strokeWidth={ICON_STROKE} />
            )}
          </IconTool>
        </div>

        {/* Right reserved slots. Listening is already a meeting: no "+ New meeting" here
              (that action stays after Stop / on Review / History). Timer + pause own one box. */}
        <div className="aw-toolbar__actions" data-bar-actions>
          {props.listening && (
            <div className="aw-toolbar__timer" data-bar-listen-timer>
              <ElapsedClock
                startedAt={props.startedAt}
                paused={props.paused}
                pausedMs={props.pausedMs ?? 0}
                pausedAt={props.pausedAt ?? null}
              />
              {/* Pause suspends capture (mic + system audio stay warm, nothing is finalized/saved) —
                      distinct from Stop (the danger rec-dot in the tools cluster), which ends the meeting. */}
              <button
                type="button"
                title={props.paused ? 'Resume recording' : 'Pause recording'}
                aria-label={props.paused ? 'Resume recording' : 'Pause recording'}
                onClick={props.onTogglePause}
                className="no-drag focus-ring grid place-items-center rounded-[10px] p-1 text-[color:var(--color-ink-3)] transition-colors duration-[var(--duration-hover)] hover:text-[color:var(--color-ink)]"
              >
                {props.paused ? (
                  <Play size={16} strokeWidth={ICON_STROKE} />
                ) : (
                  <Pause size={16} strokeWidth={ICON_STROKE} />
                )}
              </button>
              <MarkMomentButton startedAt={props.startedAt} />{/* Stop (below) ends the meeting, same as the rec-dot. */}
              <button
                type="button"
                title="Stop & end meeting"
                aria-label="Stop and end meeting"
                onClick={props.onToggleListen}
                className="no-drag focus-ring grid place-items-center rounded-[10px] p-1 text-[color:var(--color-danger)] transition-colors duration-[var(--duration-hover)] hover:brightness-125"
              >
                <Square size={14} strokeWidth={ICON_STROKE} fill="currentColor" />
              </button>
            </div>
          )}
          {props.listening ? (
            <button
              type="button"
              data-bar-transcript
              title={props.transcriptShown ? 'Hide the live transcript' : 'Show the live transcript'}
              onClick={props.onTranscript}
              className="aw-toolbar__transcript no-drag focus-ring flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-white/[0.05] px-2.5 py-1.5 text-[13px] font-semibold leading-none text-[color:var(--color-ink-2)] transition-colors duration-[var(--duration-hover)] hover:bg-white/[0.1] hover:text-[color:var(--color-ink)]"
            >
              <FileText size={13} strokeWidth={ICON_STROKE} />
              <span className="aw-toolbar__transcript-copy">Transcript</span>
            </button>
          ) : (
            <button
              type="button"
              data-bar-history
              onClick={props.onHistory}
              className="no-drag focus-ring flex items-center gap-1.5 rounded-full bg-white/[0.05] px-3 py-1.5 text-[13px] font-semibold text-[color:var(--color-ink-2)] transition-colors duration-[var(--duration-hover)] hover:bg-white/[0.1] hover:text-[color:var(--color-ink)]"
            >
              History
              <ChevronDown size={13} strokeWidth={ICON_STROKE} />
            </button>
          )}
          {props.canMinimize !== false ? (
            overlayUsesJarvisOrb('bar', props.orbStyle) ? (
              <ObsidianOrb
                orbMood={props.orbMood ?? 'idle'}
                listening={props.listening}
                title="Minimize to the orb"
                ariaLabel="Minimize to the orb"
                onActivate={props.onMinimize}
              />
            ) : (
              <JarvisOrbButton
                orbMood={props.orbMood ?? 'idle'}
                listening={props.listening}
                title="Minimize to the orb"
                ariaLabel="Minimize to the orb"
                onActivate={props.onMinimize}
              />
            )
          ) : null}
          {/* Collapse-chevron: plain ghost, not aw-fill. Submit is the only accent-filled control.
                Disabled (not hidden, so the toolbar doesn't jump) when there's nothing behind the bar
                for it to reveal — e.g. idle with no answer/history/settings open. */}
          <button
            type="button"
            data-bar-chevron
            title={
              !props.canTogglePanel ? 'Nothing to expand yet' : props.panelOpen ? 'Collapse' : 'Expand'
            }
            aria-label={
              !props.canTogglePanel ? 'Nothing to expand yet' : props.panelOpen ? 'Collapse' : 'Expand'
            }
            aria-disabled={!props.canTogglePanel}
            disabled={!props.canTogglePanel}
            onClick={props.onTogglePanel}
            className={[
              'no-drag focus-ring grid h-[32px] w-[36px] place-items-center rounded-[10px] text-[color:var(--color-ink-3)] transition-colors duration-[var(--duration-hover)]',
              props.canTogglePanel ? 'hover:text-[color:var(--color-ink)]' : 'cursor-not-allowed opacity-40'
            ].join(' ')}
          >
            {props.panelOpen ? (
              <ChevronUp size={16} strokeWidth={ICON_STROKE} />
            ) : (
              <ChevronDown size={16} strokeWidth={ICON_STROKE} />
            )}
          </button>
        </div>
      </div>
    ),
    [
      props.onSettings,
      props.listening,
      props.onCapture,
      props.capturing,
      props.captureAccel,
      props.askReadiness,
      props.privateView,
      props.screenReader,
      captureBlockedReason,
      props.spotlightReady,
      props.onSpotlightRef,
      props.mode,
      props.customModes,
      modeOpen,
      props.thinkingOn,
      props.onToggleThinking,
      thinkingBlocked,
      thinkingTitle,
      shareHideTitle,
      shareHidden,
      props.screenShareHideSupported,
      props.onToggleStealth,
      props.stealthLocked,
      props.onToggleListen,
      listenHint,
      listenBlocked,
      props.paused,
      props.startedAt,
      props.pausedMs,
      props.pausedAt,
      props.onTogglePause,
      props.transcriptShown,
      props.onTranscript,
      props.onHistory,
      props.onMinimize,
      props.canMinimize,
      props.orbMood,
      props.orbStyle,
      props.canTogglePanel,
      props.panelOpen,
      props.onTogglePanel
    ]
  )

  return (
    // The flex-col lets additional in-flow elements grow the window as needed.
    <div ref={wrapRef} className="relative flex w-full flex-col items-stretch gap-1.5">
      <div
        className={[
          'aw-widget w-full',
          // Working → fast rainbow ring; hide-from-share on → calm slow rainbow contour as the indicator.
          props.busy ? 'rainbow-ring' : shareHidden ? 'aw-hidden-rainbow' : ''
        ].join(' ')}
      >
        {/* Row 1 — hero input + ↵ submit (memoized element above). */}
        {inputRow}

        {/* Body — grid-rows 0fr<->1fr switches INSTANTLY (not transitioned); only opacity animates.
            Always rendered so the fade runs on mount rather than snapping on conditional mount/unmount.
            grid-template-rows used to be in the transitioned-properties list too, animating height over
            var(--duration-panel) on EVERY answer/suggestion mount — a layout property, not transform/
            opacity, so Chromium re-lays-out this box on every animation frame of that transition, and
            each of those frames is a real ResizeObserver tick that pushed an immediate (unthrottled,
            un-quantized-away) native window resize the whole time the panel was opening. Jumping the
            grid track straight to its final size turns that into the single instantaneous step the rest
            of the app already treats content changes as, while the opacity fade (GPU/compositor-only,
            no further layout work) keeps the same visual reveal. */}
        <div
          className="grid overflow-hidden transition-opacity duration-[var(--duration-panel)] ease-[var(--ease-spring)]"
          style={{
            gridTemplateRows: props.body ? '1fr' : '0fr',
            opacity: props.body ? 1 : 0
          }}
        >
          <div className="min-h-0">
            <div className="aw-body scroll-thin overflow-y-auto px-5 py-3" style={{ maxHeight: answerBodyMaxHeight() }}>
              {props.body}
            </div>
          </div>
        </div>

        {/* Row 2 — toolbar (memoized element above, same rationale as Row 1). */}
        {toolbarRow}
      </div>
      {blockedNote ? (
        <p
          role="status"
          className="m-0 flex items-start gap-2 px-2 text-[12px] leading-snug text-[color:var(--color-ink-2)]"
        >
          <span className="min-w-0 flex-1">{blockedNote}</span>
          <button
            type="button"
            aria-label="Dismiss"
            onClick={() => setBlockedNote(null)}
            className="no-drag focus-ring shrink-0 rounded-full p-1 text-[color:var(--color-ink-3)] hover:text-[color:var(--color-ink)]"
          >
            <X size={13} aria-hidden="true" />
          </button>
        </p>
      ) : null}

      {/* Mode row sits in the bar's own flow, under the toolbar and above whatever panel is open.
          An absolute menu covered History's search. .aw-widget clips overflow, so the row stays its sibling. */}
      {modeOpen && (
        <div
          ref={modePopoverRef}
          data-overlay
          className="glass-strong w-full rounded-[14px] p-1.5"
        >
          <ModePicker
            mode={props.mode}
            onChange={(m) => {
              props.onSetMode(m)
              setModeOpen(false)
              modeRef.current?.querySelector('button')?.focus()
            }}
            customModes={props.customModes}
            size="sm"
          />
        </div>
      )}
    </div>
  )
})
