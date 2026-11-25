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
  type CaptureRightKind,
  type CaptureRightRow,
  type CaptureTestBlock,
  type CaptureTestState
} from '@shared/capture-rights'
import type { PlatformPermissions } from '@shared/screen-permission'
import { isWindows } from '../lib/keys'
import { createRightsWatch, runRightFix } from '../lib/capture-rights-flow'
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

/** After two tries that did not turn a right on: what to check in System Settings, with the app path to add. */
export interface CaptureRightHelp {
  appName: string
  appPath: string | null
}
const HELP_AFTER_TRIES = 2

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
          <span className="break-all font-mono text-[10px]">{help.appPath}</span>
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
  hideLabel = false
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
}): JSX.Element {
  const showGranted =
    !!granted && variant === 'settings' && row.status === 'ready' && (row.kind === 'microphone' || row.kind === 'accessibility')
  return (
    <div className="flex items-start gap-2 px-2.5 py-2" data-capture-right={row.kind} data-status={row.status}>
      <span className={`mt-1.5 inline-block h-2 w-2 rounded-full ${STATUS_COLOR[row.status]}`} aria-hidden="true" />
      <div className="flex-1">
        <div className="flex items-center justify-between gap-2">
          {hideLabel ? <span /> : <span className="text-[13px] font-medium">{row.label}</span>}
          <span className="text-[11px] opacity-70">{row.statusText}</span>
        </div>
        {row.hint && <div className="text-[11px] leading-snug opacity-70">{row.hint}</div>}
        {row.buttonLabel && (
          <button type="button" onClick={() => onFix(row)} disabled={busy} className={`${BUTTON[variant]} mt-1`}>
            {busy ? 'Working…' : row.buttonLabel}
          </button>
        )}
        {help && row.status === 'needs-ok' && <CaptureRightHelpLines help={help} variant={variant} />}
        {showGranted && (
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
            {row.kind === 'microphone' && (
              <button
                type="button"
                onClick={granted.onTestMic}
                disabled={granted.micTest === 'running'}
                className={`${BUTTON[variant]}`}
              >
                {granted.micTest === 'running' ? 'Testing…' : 'Test'}
              </button>
            )}
            <button type="button" onClick={() => granted.onOpenSettings(row)} className={LINK}>
              Open settings
            </button>
            {row.kind === 'microphone' && granted.micTest && (
              <span role="status" className="text-[11px] leading-snug opacity-70">
                {MIC_TEST_TEXT[granted.micTest]}
              </span>
            )}
          </div>
        )}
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
  helpFor
}: {
  rows: CaptureRightRow[]
  busyKind: CaptureRightKind | null
  onFix: (row: CaptureRightRow) => void
  variant?: Variant
  granted?: GrantedRowActions
  helpFor?: (row: CaptureRightRow) => CaptureRightHelp | null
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
        />
      ))}
    </div>
  )
}

const BLOCK_REASONS: readonly string[] = ['permission', 'not-armed', 'unavailable']
type TestVerdict = { state: CaptureTestState; reason?: CaptureTestBlock }
/** A test result as the row's state, keeping why a blocked one could not run. */
const toVerdict = (result: { state: string; reason?: string }): TestVerdict => {
  if (result.state === 'passed' || result.state === 'failed') return { state: result.state }
  return BLOCK_REASONS.includes(result.reason ?? '')
    ? { state: 'blocked', reason: result.reason as CaptureTestBlock }
    : { state: 'blocked' }
}

/** A try is a click that leaves the right off: opening the pane, a test, a repair (a raised prompt is not one). */
const COUNTS_AS_TRY = new Set(['open-settings', 'test', 'repair'])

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
  const platform = isWindows ? 'win32' : 'darwin'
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

  const refresh = useCallback(async (): Promise<boolean> => {
    const next = await window.toto.getPermissions()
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
    setTests((t) => ({ ...t, [kind]: 'running' }))
    const verdict = toVerdict(
      await (kind === 'screen' ? window.toto.captureRightTestScreen() : runBrowserMeetingAudioTest()).catch(
        (): { state: string; reason?: string } => ({ state: 'blocked', reason: 'unavailable' })
      )
    )
    setBlocked((b) => ({ ...b, [kind]: verdict.reason }))
    setTests((t) => ({ ...t, [kind]: verdict.state }))
  }, [])

  const fix = useCallback(
    async (row: CaptureRightRow): Promise<void> => {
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
          if (paneOpened) {
            setWaiting(true)
            watchRef.current?.paneOpened()
          }
          if (prompted) watchRef.current?.asked()
          if (row.fix === 'ask' && !prompted) counted = true
        }
        if (counted) setTries((t) => ({ ...t, [row.kind]: (t[row.kind] ?? 0) + 1 }))
        await refresh().catch(() => undefined)
      } finally {
        setBusyKind(null)
      }
    },
    [opts.resumeOnboarding, refresh, runTest]
  )

  const rows = useMemo(() => (perms ? derive(perms, tests, blocked, waiting) : []), [perms, tests, blocked, waiting, derive])

  // Onboarding: once the OS says yes, the 3 s self-tests run by themselves, one after the other.
  const nextTest = opts.autoTest
    ? rows.find((r) => r.fix === 'test' && (r.kind === 'meetingAudio' || r.kind === 'screen') && !tests[r.kind])
    : undefined
  const testing = tests.meetingAudio === 'running' || tests.screen === 'running'
  useEffect(() => {
    if (nextTest && !testing) void runTest(nextTest.kind as 'meetingAudio' | 'screen')
  }, [nextTest, testing, runTest])

  const helpFor = useCallback(
    (row: CaptureRightRow): CaptureRightHelp | null => {
      if (isWindows || row.status !== 'needs-ok' || (row.kind !== 'meetingAudio' && row.kind !== 'screen')) return null
      if ((tries[row.kind] ?? 0) < HELP_AFTER_TRIES) return null
      const appPath = perms?.appBundlePath ?? null
      return { appName: appBundleName(appPath), appPath }
    },
    [perms?.appBundlePath, tries]
  )
  return { rows, busyKind, fix, refresh, helpFor }
}

/** The full panel: every right, each with its one button. */
export function CaptureRightsPanel({
  variant = 'settings',
  resumeOnboarding
}: {
  variant?: Variant
  resumeOnboarding?: boolean
}): JSX.Element {
  const { rows, busyKind, fix, helpFor } = useCaptureRights({ resumeOnboarding })
  const [micTest, setMicTest] = useState<GrantedRowActions['micTest']>(null)
  if (!rows.length) return <div className="text-[13px] opacity-70">Checking permissions…</div>
  const granted: GrantedRowActions = {
    micTest,
    onTestMic: () => {
      setMicTest('running')
      void runMicLevelTest(browserMicLevelDeps()).then(setMicTest)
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
  const { rows, busyKind, fix } = useCaptureRights()
  const row = rows.find((r) => r.kind === right)
  if (!row?.buttonLabel || row.status === 'ready') return null
  return (
    <button
      type="button"
      title={row.hint ?? undefined}
      disabled={busyKind === right}
      onClick={(e) => {
        e.stopPropagation()
        void fix(row)
      }}
      className={`${BUTTON[variant]} ml-1`}
    >
      {busyKind === right ? 'Working…' : row.buttonLabel}
    </button>
  )
}
