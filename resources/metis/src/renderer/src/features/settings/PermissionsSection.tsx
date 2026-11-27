import { useEffect, useRef, useState } from 'react'
import { AlertCircle, Check } from 'lucide-react'
import type { PlatformPermissions, ScreenCaptureCheckResult } from '@shared/ipc'
import type { ScreenDiagnosisAction } from '@shared/screen-permission'
import { nextScreenCheckPass } from '@shared/screen-capture-check'
import { PermissionDot } from '../../components/ScreenPermissionRow'
import { usePermissions } from '../../state'
import { isWindows } from '../../lib/keys'
import { RELAUNCH_TITLE, openSettingsTitle, osSettingsWhere } from '../../lib/os-settings-copy'
import { CaptureRightsPanel } from '../../components/CaptureRightRow'

/**
 * True exactly on the rising edge: screen recording just flipped to 'granted' after this component had
 * already observed it as something else. `prev === null` means "first observation since mount" and must
 * never count. On this exact edge, macOS's TCC grant exists but this already-running process's
 * ScreenCaptureKit session never saw it: it needs a relaunch, not another trip to System Settings.
 */
export function screenRecordingJustGranted(
  prev: PlatformPermissions['screenRecording'] | null,
  current: PlatformPermissions['screenRecording'],
  isWin: boolean
): boolean {
  return !isWin && prev !== null && prev !== 'granted' && current === 'granted'
}

const SETTLED = new Set(['granted', 'not-required'])
const REFUSED = new Set(['denied', 'restricted'])

export type PermissionGrantButton = 'allow' | 'repair' | 'relaunch' | 'open-settings'

/** One or two grant actions. Allow asks for microphone and screen together. Repair, Relaunch, or Open
 *  Settings is the second click only when the OS already refused or a relaunch is required. */
export function permissionGrantPlan(input: {
  microphone: string
  screen: string
  windows?: boolean
  needsRestart?: boolean
  screenAction?: ScreenDiagnosisAction
}): { buttons: PermissionGrantButton[] } {
  const secondary: PermissionGrantButton | null =
    input.screenAction === 'repair' || input.screenAction === 'move-to-applications'
      ? 'repair'
      : input.needsRestart || input.screenAction === 'relaunch'
        ? 'relaunch'
        : input.microphone === 'denied' || input.screen === 'denied' || input.screenAction === 'open-settings'
          ? 'open-settings'
          : null
  const screenNeedsPrompt =
    !SETTLED.has(input.screen) && !REFUSED.has(input.screen) && secondary !== 'repair' && secondary !== 'relaunch'
  const wantsAllow = (!SETTLED.has(input.microphone) && !REFUSED.has(input.microphone)) || screenNeedsPrompt
  const buttons: PermissionGrantButton[] = []
  if (wantsAllow) buttons.push('allow')
  if (secondary) buttons.push(secondary)
  return { buttons: buttons.slice(0, 2) }
}

type PermissionKind = 'microphone' | 'screenRecording'

const ROW_BUTTON =
  'no-drag cl-focus rounded-full bg-[var(--cl-primary)]/15 px-2.5 py-1 text-[11px] font-semibold text-[color:var(--cl-primary)] hover:bg-[var(--cl-primary)]/25 disabled:opacity-60'

/** Why each permission is needed, the same words on both platforms. */
const WHY: Record<PermissionKind, string> = {
  microphone: 'Needed to hear your side of calls.',
  screenRecording: 'Needed to answer questions about your screen and to hear the other side of calls.'
}

/**
 * One permission row (C32, Apple HIG Privacy). Not asked yet (macOS): one "Continue" that raises only this
 * row's system prompt. Denied: where to click, and one action that opens the exact privacy pane, titled for the
 * platform. Granted (or Windows with nothing refused): no action. Status re-checks when Métis becomes active
 * again (usePermissions), so a switch flipped in the OS pane shows here without a relaunch.
 */
export function PermissionRow({
  kind,
  label,
  status,
  windows,
  relaunch,
  why
}: {
  kind: PermissionKind
  label: string
  status: string
  windows: boolean
  /** The one sentence that says why this row asks, when the feature that shows it has its own reason. */
  why?: string
  /** Set when the grant only applies after a relaunch (macOS Screen Recording without a diagnosis). */
  relaunch?: { busy: boolean; run: () => void } | null
}): JSX.Element {
  const denied = status === 'denied'
  // macOS only: Windows raises no prompt for a desktop app, so there is nothing to ask there.
  const notYetAsked = !windows && (status === 'not-determined' || status === 'unknown')
  return (
    <div className="cl-card flex items-start gap-2 px-2.5 py-2" data-permission-row={kind}>
      <PermissionDot status={status} />
      <div className="flex-1">
        <div className="flex items-center justify-between">
          <span className="text-[13px] font-medium text-[color:var(--cl-foreground)]">{label}</span>
          <span className="text-[11px] capitalize text-[color:var(--cl-muted-foreground)]">
            {status.replace(/-/g, ' ')}
          </span>
        </div>
        <div className="text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
          {why ?? WHY[kind]}
          {denied ? ` ${osSettingsWhere(kind, windows)}` : ''}
        </div>
        {relaunch ? (
          <div className="mt-1 flex items-center gap-2">
            <span className="text-[11px] leading-snug text-[color:var(--cl-primary)]">
              Granted. macOS turns it on when Métis relaunches.
            </span>
            <button type="button" onClick={relaunch.run} disabled={relaunch.busy} className={ROW_BUTTON}>
              {relaunch.busy ? 'Relaunching…' : RELAUNCH_TITLE}
            </button>
          </div>
        ) : notYetAsked ? (
          <button
            type="button"
            // HIG P3 pre-alert: one button, titled Continue: the microphone's own system prompt, or for Screen
            // Recording (no prompt can say yes) the pane plus the guided helper.
            onClick={() =>
              void (
                kind === 'screenRecording'
                  ? window.toto.openPermissionHelper(kind)
                  : window.toto.requestPermissionsUpfront(kind)
              ).catch(() => null)
            }
            className={`${ROW_BUTTON} mt-1`}
          >
            Continue
          </button>
        ) : (
          denied && (
            <button
              type="button"
              onClick={() => void window.toto.openPermissionHelper(kind)}
              className="no-drag cl-focus mt-0.5 text-[11px] font-medium text-[color:var(--cl-primary)] hover:underline"
            >
              {openSettingsTitle(windows)}
            </button>
          )
        )}
      </div>
    </div>
  )
}

export function PermissionsSection(): JSX.Element {
  const { permissions } = usePermissions()
  const [lastCheckPass, setLastCheckPass] = useState<ScreenCaptureCheckResult['pass'] | null>(null)
  const [checkBusy, setCheckBusy] = useState(false)
  const [checkResult, setCheckResult] = useState<ScreenCaptureCheckResult | null>(null)
  const [canReadFrame, setCanReadFrame] = useState<boolean | null>(null)
  const alive = useRef(true)
  const checkLock = useRef(false)
  useEffect(() => {
    alive.current = true
    void window.toto
      .getSettings()
      .then((settings) => {
        if (alive.current) setCanReadFrame(settings.visionReady === true)
      })
      .catch(() => {
        if (alive.current) setCanReadFrame(false)
      })
    return () => {
      alive.current = false
    }
  }, [])

  const runScreenCheck = (): void => {
    if (checkLock.current) return
    checkLock.current = true
    const pass = nextScreenCheckPass(lastCheckPass)
    setCheckBusy(true)
    void window.toto
      .screenCaptureCheck(pass)
      .then((result) => {
        if (!alive.current) return
        setLastCheckPass(result.pass)
        setCheckResult(result)
      })
      .catch((err) => {
        if (!alive.current) return
        setLastCheckPass(pass)
        setCheckResult({
          ok: false,
          pass,
          message: err instanceof Error ? err.message : 'Screen capture check failed.'
        })
      })
      .finally(() => {
        checkLock.current = false
        if (alive.current) setCheckBusy(false)
      })
  }
  const checkState = checkBusy ? 'checking' : checkResult ? (checkResult.ok ? 'passed' : 'failed') : 'idle'

  if (!permissions) {
    return <div className="text-[13px] text-[color:var(--cl-muted-foreground)]">Checking permissions…</div>
  }
  // One guided flow: one row per right (microphone, meeting audio, screen, accessibility on macOS), one button
  // each. Re-checks on focus and every 2 s while a System Settings pane is open. The screen capture check stays.
  return (
    <div className="flex flex-col gap-2">
      <div className="cl-card">
        <CaptureRightsPanel />
      </div>
      <div className="cl-card flex flex-col gap-1.5 px-2.5 py-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[13px] font-medium text-[color:var(--cl-foreground)]">Screen capture check</span>
          <button
            type="button"
            onClick={runScreenCheck}
            disabled={checkBusy || (lastCheckPass != null && canReadFrame === false)}
            title={
              lastCheckPass != null && canReadFrame === false
                ? 'Connect an AI that can read images in Settings → AI first.'
                : undefined
            }
            className="no-drag cl-focus rounded-full bg-[var(--cl-primary)]/15 px-2.5 py-1 text-[11px] font-semibold text-[color:var(--cl-primary)] hover:bg-[var(--cl-primary)]/25 disabled:opacity-60"
          >
            {checkBusy
              ? lastCheckPass == null
                ? 'Checking…'
                : 'Asking the model…'
              : lastCheckPass == null
                ? 'Check screen capture'
                : 'Check again with AI'}
          </button>
        </div>
        <div className="text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
          {canReadFrame
            ? 'The first check only looks at permission. Check again to ask your AI to read one frame. That frame goes to the AI you connected. The written result stays on this computer.'
            : 'The first check only looks at permission. A second check can ask an AI to read one frame once one that can read images is connected in Settings → AI. The written result stays on this computer.'}
        </div>
        <div role="status" data-check-state={checkState}>
          {checkBusy ? (
            <span className="text-[12px] text-[color:var(--cl-muted-foreground)]">Checking…</span>
          ) : (
            checkResult && (
              <div
                className={[
                  'flex items-start gap-1.5 text-[12px]',
                  checkResult.ok ? 'text-[color:var(--cl-success)]' : 'text-[color:var(--cl-destructive)]'
                ].join(' ')}
              >
                {checkResult.ok ? (
                  <Check size={13} className="mt-0.5 shrink-0" />
                ) : (
                  <AlertCircle size={13} className="mt-0.5 shrink-0" />
                )}
                <span>
                  {checkResult.message}
                  {checkResult.ok && checkResult.preview ? ` ${checkResult.preview}` : ''}
                </span>
              </div>
            )
          )}
        </div>
      </div>
    </div>
  )
}
