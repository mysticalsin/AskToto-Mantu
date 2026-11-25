/**
 * CaptureRightRow.tsx: the one guided permissions UI. One row per right (Microphone, Meeting audio, Screen,
 * Accessibility on macOS), a plain status word, one hint line and ONE button that does the right next thing
 * (see @shared/capture-rights). Used by Settings, by onboarding's setup step and, as CaptureRightFix, inline
 * where Listen or Capture finds a right missing, so the person is never left with a dead error.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  deriveCaptureRights,
  type CaptureRightKind,
  type CaptureRightRow,
  type CaptureTestState
} from '@shared/capture-rights'
import type { PlatformPermissions } from '@shared/screen-permission'
import { isWindows } from '../lib/keys'
import { createRightsWatch, runRightFix } from '../lib/capture-rights-flow'
import { runBrowserMeetingAudioTest } from '../lib/meeting-audio-test'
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

export function CaptureRightRowView({
  row,
  busy,
  onFix,
  variant = 'settings'
}: {
  row: CaptureRightRow
  busy: boolean
  onFix: (row: CaptureRightRow) => void
  variant?: Variant
}): JSX.Element {
  return (
    <div className="flex items-start gap-2 px-2.5 py-2" data-capture-right={row.kind} data-status={row.status}>
      <span className={`mt-1.5 inline-block h-2 w-2 rounded-full ${STATUS_COLOR[row.status]}`} aria-hidden="true" />
      <div className="flex-1">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[13px] font-medium">{row.label}</span>
          <span className="text-[11px] opacity-70">{row.statusText}</span>
        </div>
        {row.hint && <div className="text-[11px] leading-snug opacity-70">{row.hint}</div>}
        {row.buttonLabel && (
          <button type="button" onClick={() => onFix(row)} disabled={busy} className={`${BUTTON[variant]} mt-1`}>
            {busy ? 'Working…' : row.buttonLabel}
          </button>
        )}
      </div>
    </div>
  )
}

export function CaptureRightsList({
  rows,
  busyKind,
  onFix,
  variant
}: {
  rows: CaptureRightRow[]
  busyKind: CaptureRightKind | null
  onFix: (row: CaptureRightRow) => void
  variant?: Variant
}): JSX.Element {
  return (
    <div className="flex flex-col">
      {rows.map((row) => (
        <CaptureRightRowView key={row.kind} row={row} busy={busyKind === row.kind} onFix={onFix} variant={variant} />
      ))}
    </div>
  )
}

const toTestState = (state: string): CaptureTestState =>
  state === 'passed' ? 'passed' : state === 'failed' ? 'failed' : 'blocked'

/** Live rights: reads permissions, runs the two self-tests, re-checks on focus and while a pane is open. */
export function useCaptureRights(opts: { resumeOnboarding?: boolean } = {}) {
  const [perms, setPerms] = useState<PlatformPermissions | null>(null)
  const [tests, setTests] = useState<{ meetingAudio?: CaptureTestState; screen?: CaptureTestState }>({})
  const [busyKind, setBusyKind] = useState<CaptureRightKind | null>(null)
  const testsRef = useRef(tests)
  testsRef.current = tests
  const micPending = useRef<AbortController | null>(null)
  const platform = isWindows ? 'win32' : 'darwin'
  const derive = useCallback(
    (p: PlatformPermissions, t: typeof tests) => deriveCaptureRights({ platform, perms: p, tests: t }),
    [platform]
  )
  const watchRef = useRef<ReturnType<typeof createRightsWatch> | null>(null)

  const refresh = useCallback(async (): Promise<boolean> => {
    const next = await window.toto.getPermissions()
    setPerms(next)
    return derive(next, testsRef.current).every((r) => r.status !== 'needs-ok')
  }, [derive])

  useEffect(() => {
    const watch = createRightsWatch({
      refresh,
      onFocus: (cb) => {
        window.addEventListener('focus', cb)
        return () => window.removeEventListener('focus', cb)
      }
    })
    watchRef.current = watch
    watch.start()
    void refresh().catch(() => undefined)
    return () => watch.stop()
  }, [refresh])

  const runTest = useCallback(async (kind: 'meetingAudio' | 'screen'): Promise<void> => {
    setTests((t) => ({ ...t, [kind]: 'running' }))
    const state =
      kind === 'screen'
        ? toTestState((await window.toto.captureRightTestScreen().catch(() => ({ state: 'blocked' }))).state)
        : toTestState((await runBrowserMeetingAudioTest().catch(() => ({ state: 'blocked' }))).state)
    setTests((t) => ({ ...t, [kind]: state }))
  }, [])

  const fix = useCallback(
    async (row: CaptureRightRow): Promise<void> => {
      setBusyKind(row.kind)
      try {
        if (row.fix === 'test' && (row.kind === 'meetingAudio' || row.kind === 'screen')) {
          await runTest(row.kind)
        } else {
          if (row.fix === 'ask' && row.kind === 'microphone' && isWindows) await requestSetupMic(micPending)
          const { paneOpened } = await runRightFix(row.fix, row.kind, window.toto, {
            resumeOnboarding: opts.resumeOnboarding,
            storage: window.localStorage
          })
          if (paneOpened) watchRef.current?.paneOpened()
        }
        await refresh().catch(() => undefined)
      } finally {
        setBusyKind(null)
      }
    },
    [opts.resumeOnboarding, refresh, runTest]
  )

  const rows = useMemo(() => (perms ? derive(perms, tests) : []), [perms, tests, derive])
  return { rows, busyKind, fix, refresh }
}

/** The full panel: every right, each with its one button. */
export function CaptureRightsPanel({
  variant = 'settings',
  resumeOnboarding
}: {
  variant?: Variant
  resumeOnboarding?: boolean
}): JSX.Element {
  const { rows, busyKind, fix } = useCaptureRights({ resumeOnboarding })
  if (!rows.length) return <div className="text-[13px] opacity-70">Checking permissions…</div>
  return <CaptureRightsList rows={rows} busyKind={busyKind} onFix={(row) => void fix(row)} variant={variant} />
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
