/**
 * CaptureRightRow.tsx: the one guided permissions UI. One row per right (Microphone, Meeting audio, Screen,
 * Accessibility on macOS), a plain status word, one hint line and ONE button that does the right next thing
 * (see @shared/capture-rights). Used by Settings, by onboarding's setup step and, as CaptureRightFix, inline
 * where Listen or Capture finds a right missing, so the person is never left with a dead error.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  appBundleName,
  deriveCaptureRights,
  MICROPHONE_MISSING_HINT,
  withMicrophoneDevices,
  withScreenReader,
  withSpeakerDevices,
  type CaptureRightKind,
  type CaptureRightRow,
  type CaptureTestBlock,
  type CaptureTestState
} from '@shared/capture-rights'
import type { PlatformPermissions } from '@shared/screen-permission'
import { settingsCopyPlatform } from '@shared/encryption-at-rest-copy'
import { screenReaderFromAvailability } from '../lib/ask-placeholder'
import { isLinux, isWindows } from '../lib/keys'
import {
  MEETING_LIVE_POLL_MS,
  STOP_MEETING_TO_TEST,
  bindMeetingLiveWatch,
  createRightsWatch,
  meetingIsLive,
  runRightFix,
  subscribeMeetingLive
} from '../lib/capture-rights-flow'
import { runBrowserMeetingAudioTest } from '../lib/meeting-audio-test'
import { browserMicLevelDeps, runMicLevelTest, type MicLevelTestResult } from '../lib/mic-level-test'
import { requestSetupMic } from './OnboardingMicSetup'

type Variant = 'settings' | 'onboarding'
const BUTTON: Record<Variant, string> = {
  settings:
    'no-drag cl-focus rounded-full bg-[var(--cl-primary)]/15 px-2.5 py-1 text-[11px] font-semibold text-[color:var(--cl-primary)] hover:bg-[var(--cl-primary)]/25 disabled:opacity-60',
  onboarding:
    'no-drag focus-ring rounded-full bg-[var(--color-accent)]/15 px-2.5 py-1 text-[11px] font-semibold text-[color:var(--color-accent-2)] hover:bg-[var(--color-accent)]/25 disabled:opacity-60'
}
const STATUS_COLOR: Record<CaptureRightRow['status'], string> = {
  ready: 'bg-[var(--cl-success)]',
  'needs-ok': 'bg-white/30',
  blocked: 'bg-[var(--cl-destructive)]'
}

function statusDot(row: CaptureRightRow): string {
  if (row.hint === MICROPHONE_MISSING_HINT) return STATUS_COLOR['needs-ok']
  return STATUS_COLOR[row.status]
}

/** What a granted Microphone or Accessibility row still offers in Settings: a small Test (microphone only) and a link to the OS pane. */
export interface GrantedRowActions {
  /** Result of the last microphone test, or 'running' while its 3 seconds run. */
  micTest: MicLevelTestResult | 'running' | null
  onTestMic: () => void
  onOpenSettings: (row: CaptureRightRow) => void
}
const MIC_TEST_TEXT: Record<MicLevelTestResult | 'running', string> = {
  running: 'Listening for 3 seconds. Say something.',
  heard: 'Your microphone is picking you up.',
  silent: 'No sound came through. Check your microphone, then test again.',
  blocked: 'The microphone could not be opened. Check it is plugged in and allowed.'
}
const LINK =
  'no-drag cl-focus text-[11px] font-medium text-[color:var(--cl-primary)] hover:underline disabled:opacity-60'
const HINT_SLOT = 'min-h-[1.25rem] text-[11px] leading-snug opacity-70'
const ACTION_SLOT = 'mt-1 min-h-[1.75rem]'

type RowPhase = 'idle' | 'testing' | 'passed' | 'failed' | 'blocked'

function micPhase(mic: GrantedRowActions['micTest'] | undefined): RowPhase {
  if (mic === 'running') return 'testing'
  if (mic === 'heard') return 'passed'
  if (mic === 'silent') return 'failed'
  if (mic === 'blocked') return 'blocked'
  return 'idle'
}

function rowPhase(row: CaptureRightRow, mic: GrantedRowActions['micTest'] | undefined): RowPhase {
  if (row.kind === 'microphone') return micPhase(mic)
  return row.testState ?? 'idle'
}

/** After two tries that did not turn a right on: what to check in System Settings, with the app path to add. */
export interface CaptureRightHelp {
  appName: string
  appPath: string | null
}
const HELP_AFTER_TRIES = 2

/** The list hint is a Mac privacy pane. Windows and Linux have no such list to add the app to. */
export function showCaptureRightMacHelp(input: {
  platform: 'mac' | 'windows' | 'linux'
  status: CaptureRightRow['status']
  kind: CaptureRightRow['kind']
  tries: number
}): boolean {
  if (input.platform !== 'mac') return false
  if (input.status !== 'needs-ok') return false
  if (input.kind !== 'meetingAudio' && input.kind !== 'screen') return false
  return input.tries >= HELP_AFTER_TRIES
}

/** A meeting-audio self-test (the ready re-test or the needs-ok Test) must not run while Listen is on. */
function meetingAudioHeld(row: CaptureRightRow, variant: Variant, live: boolean | undefined): boolean {
  if (live !== true && !meetingIsLive()) return false
  if (row.kind !== 'meetingAudio') return false
  if (row.fix === 'test') return true
  return variant === 'settings' && row.status === 'ready'
}

function CaptureRightHelpLines({ help, variant }: { help: CaptureRightHelp; variant: Variant }): JSX.Element {
  const [copied, setCopied] = useState(false)
  const copy = (): void => {
    if (!help.appPath) return
    void navigator.clipboard
      ?.writeText(help.appPath)
      .then(() => setCopied(true))
      .catch(() => undefined)
  }
  return (
    <div className="mt-1 flex flex-col gap-1 text-[11px] leading-snug opacity-80" data-capture-help>
      <span>Is "{help.appName}" switched on in the list?</span>
      {help.appPath && (
        <>
          <span>If it is missing, add it with the + button. Its path:</span>
          <span className="break-all font-mono text-[11px]">{help.appPath}</span>
          <button type="button" onClick={copy} className={`${BUTTON[variant]} w-fit`}>
            {copied ? 'Copied' : 'Copy path'}
          </button>
        </>
      )}
    </div>
  )
}

export function CaptureRightRowView({
  row,
  busy,
  onFix,
  variant = 'settings',
  granted,
  help,
  hideLabel = false,
  meetingLive,
  stacked = false,
  openSettings = true
}: {
  row: CaptureRightRow
  busy: boolean
  onFix: (row: CaptureRightRow) => void
  variant?: Variant
  granted?: GrantedRowActions
  /** Set once earlier tries failed: shows what to check. */
  help?: CaptureRightHelp | null
  /** The surrounding card already names the right (onboarding's combined row). */
  hideLabel?: boolean
  /** Settings is open during a live meeting: meeting-audio tests must not arm or play a tone. */
  meetingLive?: boolean
  /** False when this computer has no settings pane for the right. */
  openSettings?: boolean
  /** Onboarding setup: dot and status on one line, then the hint, then the button. */
  stacked?: boolean
}): JSX.Element {
  const phase = rowPhase(row, granted?.micTest)
  const showGranted =
    !!granted &&
    variant === 'settings' &&
    row.status === 'ready' &&
    (row.kind === 'microphone' || row.kind === 'accessibility')
  const selfTesting = phase === 'testing' && (row.kind === 'meetingAudio' || row.kind === 'screen')
  const retest =
    variant === 'settings' && row.status === 'ready' && (row.kind === 'meetingAudio' || row.kind === 'screen')
  const retestLabel = row.kind === 'screen' ? 'Test screen' : 'Test meeting audio'
  const held = meetingAudioHeld(row, variant, meetingLive)
  const blockTone = (): boolean => meetingAudioHeld(row, variant, meetingLive)
  const hintText = held ? STOP_MEETING_TO_TEST : row.hint
  const action = (
    <>
      {selfTesting ? (
        <button type="button" disabled className={BUTTON[variant]}>
          Testing…
        </button>
      ) : row.buttonLabel ? (
        <button
          type="button"
          onClick={() => {
            if (blockTone()) return
            onFix(row)
          }}
          disabled={busy || held}
          className={BUTTON[variant]}
        >
          {busy ? 'Working…' : row.buttonLabel}
        </button>
      ) : retest ? (
        <button
          type="button"
          onClick={() => {
            if (blockTone()) return
            onFix({ ...row, fix: 'test' })
          }}
          disabled={busy || held}
          className={BUTTON[variant]}
        >
          {retestLabel}
        </button>
      ) : granted && showGranted ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {row.kind === 'microphone' && row.hint !== MICROPHONE_MISSING_HINT && (
            <button
              type="button"
              onClick={granted.onTestMic}
              disabled={granted.micTest === 'running'}
              className={BUTTON[variant]}
            >
              {granted.micTest === 'running' ? 'Testing…' : 'Test'}
            </button>
          )}
          {openSettings && (
            <button type="button" onClick={() => granted.onOpenSettings(row)} className={LINK}>
              Open settings
            </button>
          )}
          {row.kind === 'microphone' &&
            granted.micTest &&
            !(granted.micTest === 'blocked' && row.hint === MICROPHONE_MISSING_HINT) && (
            <span role="status" className="text-[11px] leading-snug opacity-70">
              {MIC_TEST_TEXT[granted.micTest]}
            </span>
          )}
        </div>
      ) : null}
    </>
  )
  if (stacked) {
    return (
      <div
        className="grid grid-cols-[8px_1fr] items-center gap-x-2 gap-y-1.5"
        data-capture-right={row.kind}
        data-status={row.status}
        data-test-state={phase}
        data-capture-layout="stack"
      >
        <span className={`h-2 w-2 rounded-full ${statusDot(row)}`} aria-hidden="true" />
        <span className="text-[11px] leading-snug opacity-70">{row.statusText}</span>
        {hintText ? (
          <p data-capture-hint="" className="col-start-2 m-0 text-[11px] leading-snug opacity-70">
            {hintText}
          </p>
        ) : null}
        <div data-capture-action="" className="col-start-2">
          {action}
        </div>
        {help && row.status === 'needs-ok' && (
          <div className="col-start-2">
            <CaptureRightHelpLines help={help} variant={variant} />
          </div>
        )}
      </div>
    )
  }
  return (
    <div
      className="flex items-start gap-2 px-2.5 py-2"
      data-capture-right={row.kind}
      data-status={row.status}
      data-test-state={phase}
    >
      <span className={`mt-1.5 inline-block h-2 w-2 rounded-full ${statusDot(row)}`} aria-hidden="true" />
      <div className="flex-1">
        <div className="flex items-center justify-between gap-2">
          {hideLabel ? <span /> : <span className="text-[13px] font-medium">{row.label}</span>}
          <span className="text-[11px] opacity-70">{row.statusText}</span>
        </div>
        <div data-capture-hint="" className={HINT_SLOT}>
          {hintText}
        </div>
        <div data-capture-action="" className={ACTION_SLOT}>
          {action}
        </div>
        {help && row.status === 'needs-ok' && <CaptureRightHelpLines help={help} variant={variant} />}
      </div>
    </div>
  )
}

export function CaptureRightsList({
  rows,
  busyKind,
  onFix,
  variant,
  granted,
  helpFor,
  meetingLive,
  openSettings
}: {
  rows: CaptureRightRow[]
  busyKind: CaptureRightKind | null
  onFix: (row: CaptureRightRow) => void
  variant?: Variant
  granted?: GrantedRowActions
  helpFor?: (row: CaptureRightRow) => CaptureRightHelp | null
  meetingLive?: boolean
  openSettings?: boolean
}): JSX.Element {
  return (
    <div className="flex flex-col">
      {rows.map((row) => (
        <CaptureRightRowView
          key={row.kind}
          row={row}
          busy={busyKind === row.kind}
          onFix={onFix}
          variant={variant}
          granted={granted}
          help={helpFor?.(row) ?? null}
          meetingLive={meetingLive}
          openSettings={openSettings}
        />
      ))}
    </div>
  )
}

const BLOCK_REASONS: readonly string[] = ['permission', 'not-armed', 'unavailable']
type TestVerdict = { state: CaptureTestState; reason?: CaptureTestBlock }
/** A test result as the row's state, keeping why a blocked one could not run. */
export function toVerdict(result: { state: string; reason?: string }): TestVerdict {
  if (result.state === 'passed' || result.state === 'failed') return { state: result.state }
  return BLOCK_REASONS.includes(result.reason ?? '')
    ? { state: 'blocked', reason: result.reason as CaptureTestBlock }
    : { state: 'blocked' }
}

/** A try is a click that leaves the right off: opening the pane, a test, a repair (a raised prompt is not one). */
const COUNTS_AS_TRY = new Set(['open-settings', 'test', 'repair'])

/** How many microphones and speakers this computer lists. Null until the list is read. */
export function useAudioDeviceCounts(): { input: number; output: number } | null {
  const [counts, setCounts] = useState<{ input: number; output: number } | null>(null)
  useEffect(() => {
    const devices = navigator.mediaDevices
    if (!devices?.enumerateDevices) return
    let alive = true
    const read = (): void => {
      void devices
        .enumerateDevices()
        .then((list) => {
          if (!alive) return
          setCounts({
            input: list.filter((device) => device.kind === 'audioinput').length,
            output: list.filter((device) => device.kind === 'audiooutput').length
          })
        })
        .catch(() => {
          if (alive) setCounts(null)
        })
    }
    read()
    devices.addEventListener('devicechange', read)
    return () => {
      alive = false
      devices.removeEventListener('devicechange', read)
    }
  }, [])
  return counts
}

/** Live rights: reads permissions, runs the two self-tests, re-checks on focus and while a pane is open. */
export function useCaptureRights(opts: { resumeOnboarding?: boolean; autoTest?: boolean } = {}) {
  const [perms, setPerms] = useState<PlatformPermissions | null>(null)
  const [tests, setTests] = useState<{ meetingAudio?: CaptureTestState; screen?: CaptureTestState }>({})
  const [blocked, setBlocked] = useState<{ meetingAudio?: CaptureTestBlock; screen?: CaptureTestBlock }>({})
  const [busyKind, setBusyKind] = useState<CaptureRightKind | null>(null)
  const [waiting, setWaiting] = useState(false)
  const [tries, setTries] = useState<Partial<Record<CaptureRightKind, number>>>({})
  const testsRef = useRef(tests)
  testsRef.current = tests
  const micPending = useRef<AbortController | null>(null)
  const platform = isWindows ? 'win32' : isLinux ? 'linux' : 'darwin'
  const derive = useCallback(
    (p: PlatformPermissions, t: typeof tests, b: typeof blocked = {}, w = false) =>
      deriveCaptureRights({ platform, perms: p, tests: t, blocked: b, ui: { waiting: w } }),
    [platform]
  )
  const blockedRef = useRef(blocked)
  blockedRef.current = blocked
  const waitingRef = useRef(waiting)
  waitingRef.current = waiting
  const watchRef = useRef<ReturnType<typeof createRightsWatch> | null>(null)
  const alive = useRef(true)
  const inflight = useRef<{ meetingAudio?: boolean; screen?: boolean }>({})
  const [meetingLive, setMeetingLiveState] = useState(meetingIsLive)
  const [readerOff, setReaderOff] = useState(false)
  useEffect(() => {
    alive.current = true
    const read = window.toto?.getSettings
    if (typeof read === 'function') {
      void read()
        .then((settings) => {
          if (!alive.current) return
          setReaderOff(screenReaderFromAvailability(settings.ocrAvailable, settingsCopyPlatform()) === 'off')
        })
        .catch(() => undefined)
    }
    return () => {
      alive.current = false
    }
  }, [])
  useEffect(() => {
    bindMeetingLiveWatch(() => {
      try {
        return window.toto
      } catch {
        return undefined
      }
    })
    const read = (): void => {
      if (alive.current) setMeetingLiveState(meetingIsLive())
    }
    const stopWatch = subscribeMeetingLive(() => {
      if (alive.current) setMeetingLiveState(meetingIsLive())
    })
    const timer = setInterval(read, MEETING_LIVE_POLL_MS)
    return () => {
      stopWatch()
      clearInterval(timer)
    }
  }, [])

  const refresh = useCallback(async (): Promise<boolean> => {
    const next = await window.toto.getPermissions()
    if (!alive.current) return false
    setPerms(next)
    const gate = next.screenDiagnosis?.state
    if (gate !== 'denied' && gate !== 'not-effective') setWaiting(false) // the switch was flipped: stop saying we wait
    return derive(next, testsRef.current, blockedRef.current, waitingRef.current).every((r) => r.status !== 'needs-ok')
  }, [derive])

  useEffect(() => {
    const watch = createRightsWatch({
      refresh,
      onFocus: (cb) => {
        const onFocus = (): void => {
          if (!alive.current) return
          // Back from System Settings: a test that failed before the switch was flipped runs again.
          setTests((t) => ({
            meetingAudio: t.meetingAudio === 'failed' ? undefined : t.meetingAudio,
            screen: t.screen === 'failed' ? undefined : t.screen
          }))
          cb()
        }
        window.addEventListener('focus', onFocus)
        return () => window.removeEventListener('focus', onFocus)
      }
    })
    watchRef.current = watch
    watch.start()
    void refresh().catch(() => undefined)
    return () => watch.stop()
  }, [refresh])

  const runTest = useCallback(async (kind: 'meetingAudio' | 'screen'): Promise<void> => {
    if (!alive.current || inflight.current[kind]) return
    if (kind === 'meetingAudio' && meetingIsLive()) return
    inflight.current[kind] = true
    setTests((t) => ({ ...t, [kind]: 'running' }))
    try {
      const verdict = toVerdict(
        await (kind === 'screen' ? window.toto.captureRightTestScreen() : runBrowserMeetingAudioTest()).catch(
          (): { state: string; reason?: string } => ({ state: 'blocked', reason: 'unavailable' })
        )
      )
      if (!alive.current) return
      setBlocked((b) => ({ ...b, [kind]: verdict.reason }))
      setTests((t) => ({ ...t, [kind]: verdict.state }))
    } finally {
      inflight.current[kind] = false
    }
  }, [])

  const fix = useCallback(
    async (row: CaptureRightRow): Promise<void> => {
      // A second click in the same turn must not count as another try or clear the in-flight test.
      if (!alive.current) return
      if (row.fix === 'test' && (row.kind === 'meetingAudio' || row.kind === 'screen') && inflight.current[row.kind]) {
        return
      }
      if (row.kind === 'meetingAudio' && row.fix === 'test' && meetingIsLive()) return
      setBusyKind(row.kind)
      try {
        let counted = COUNTS_AS_TRY.has(row.fix)
        if (row.fix === 'test' && (row.kind === 'meetingAudio' || row.kind === 'screen')) {
          await runTest(row.kind)
        } else {
          if (row.fix === 'ask' && row.kind === 'microphone' && isWindows) await requestSetupMic(micPending)
          const { paneOpened, prompted } = await runRightFix(row.fix, row.kind, window.toto, {
            resumeOnboarding: opts.resumeOnboarding,
            storage: window.localStorage
          })
          if (!alive.current) return
          if (paneOpened) {
            setWaiting(true)
            watchRef.current?.paneOpened()
          }
          if (prompted) watchRef.current?.asked()
          if (row.fix === 'ask' && !prompted) counted = true
        }
        if (!alive.current) return
        if (counted) setTries((t) => ({ ...t, [row.kind]: (t[row.kind] ?? 0) + 1 }))
        await refresh().catch(() => undefined)
      } finally {
        if (alive.current) setBusyKind(null)
      }
    },
    [opts.resumeOnboarding, refresh, runTest]
  )

  const audioDevices = useAudioDeviceCounts()
  const rows = useMemo(
    () =>
      perms
        ? derive(perms, tests, blocked, waiting).map((row) =>
            withScreenReader(
              withSpeakerDevices(withMicrophoneDevices(row, audioDevices?.input ?? null), audioDevices?.output ?? null),
              readerOff
            )
          )
        : [],
    [perms, tests, blocked, waiting, derive, audioDevices, readerOff]
  )

  // Onboarding: once the OS says yes, the 3 s self-tests run by themselves, one after the other.
  const nextTest = opts.autoTest
    ? rows.find((r) => {
        if (r.fix !== 'test' || (r.kind !== 'meetingAudio' && r.kind !== 'screen') || tests[r.kind]) return false
        if (r.kind === 'meetingAudio' && meetingLive) return false
        return true
      })
    : undefined
  const testing = tests.meetingAudio === 'running' || tests.screen === 'running'
  useEffect(() => {
    if (nextTest?.kind === 'meetingAudio' && meetingIsLive()) return
    if (nextTest && !testing) void runTest(nextTest.kind as 'meetingAudio' | 'screen')
  }, [nextTest, testing, runTest, meetingLive])

  const helpFor = useCallback(
    (row: CaptureRightRow): CaptureRightHelp | null => {
      const platformName = isWindows ? 'windows' : isLinux ? 'linux' : 'mac'
      if (
        !showCaptureRightMacHelp({
          platform: platformName,
          status: row.status,
          kind: row.kind,
          tries: tries[row.kind] ?? 0
        })
      )
        return null
      const appPath = perms?.appBundlePath ?? null
      return { appName: appBundleName(appPath), appPath }
    },
    [perms?.appBundlePath, tries]
  )
  return { rows, busyKind, fix, refresh, helpFor, meetingLive, platform }
}

/** The full panel: every right, each with its one button. */
export function CaptureRightsPanel({
  variant = 'settings',
  resumeOnboarding
}: {
  variant?: Variant
  resumeOnboarding?: boolean
}): JSX.Element {
  const { rows, busyKind, fix, helpFor, meetingLive, platform } = useCaptureRights({ resumeOnboarding })
  const [micTest, setMicTest] = useState<GrantedRowActions['micTest']>(null)
  const alive = useRef(true)
  const micInflight = useRef(false)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  if (!rows.length) return <div className="text-[13px] opacity-70">Checking permissions…</div>
  const granted: GrantedRowActions = {
    micTest,
    onTestMic: () => {
      if (micInflight.current) return
      micInflight.current = true
      setMicTest('running')
      void runMicLevelTest(browserMicLevelDeps())
        .then((result) => {
          if (alive.current) setMicTest(result)
        })
        .catch(() => {
          if (alive.current) setMicTest('blocked')
        })
        .finally(() => {
          micInflight.current = false
        })
    },
    onOpenSettings: (row) => void window.toto.captureRightAsk(row.kind).catch(() => undefined)
  }
  return (
    <CaptureRightsList
      rows={rows}
      busyKind={busyKind}
      onFix={(row) => void fix(row)}
      variant={variant}
      granted={granted}
      helpFor={helpFor}
      meetingLive={meetingLive}
      openSettings={platform !== 'linux'}
    />
  )
}

/** Inline, one right only: the single button where Listen or Capture found it missing. Nothing when it is fine. */
export function CaptureRightFix({
  right,
  variant = 'onboarding'
}: {
  right: CaptureRightKind
  variant?: Variant
}): JSX.Element | null {
  const { rows, busyKind, fix, meetingLive } = useCaptureRights()
  const row = rows.find((r) => r.kind === right)
  if (!row?.buttonLabel || row.status === 'ready') return null
  const held = row.kind === 'meetingAudio' && row.fix === 'test' && (meetingLive || meetingIsLive())
  return (
    <button
      type="button"
      title={held ? STOP_MEETING_TO_TEST : (row.hint ?? undefined)}
      disabled={busyKind === right || held}
      onClick={(e) => {
        e.stopPropagation()
        if (row.kind === 'meetingAudio' && row.fix === 'test' && (held || meetingIsLive())) return
        void fix(row)
      }}
      className={`${BUTTON[variant]} ml-1`}
    >
      {busyKind === right ? 'Working…' : row.buttonLabel}
    </button>
  )
}
