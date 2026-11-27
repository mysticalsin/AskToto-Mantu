/**
 * OnboardingAccessSetup.tsx: the setup scene's Accessibility row actions, plus the transcription row's actions
 * (moved out of OnboardingExperience.tsx unchanged so that file does not grow).
 *
 * Accessibility (macOS) types the dictated text and watches the hold-to-talk key. The app cannot prompt for it, so the
 * row says why, opens the exact System Settings pane (with the guided helper) and re-checks when the user is back.
 * Windows has no such permission: the same row points at the microphone privacy page instead.
 */
import type { PublicSettings } from '@shared/ipc'
import type { PlatformPermissions } from '@shared/screen-permission'
import { settingsCopyPlatform } from '@shared/encryption-at-rest-copy'
import { nudgeOnDeviceDownload } from '../lib/on-device-speech-wait'
import { openSettingsTitle, osSettingsWhere } from '../lib/os-settings-copy'
import { asrRowNeedsRepair, asrRowNeedsRetry, type SetupRow, type SetupRowState } from '../lib/onboarding-setup-rows'

const NOTE = 'text-[11px] leading-snug text-[color:var(--color-ink-3)]'
const SOFT_BUTTON =
  'no-drag focus-ring rounded-full bg-[var(--color-accent)]/15 px-2.5 py-1 text-[11px] font-semibold text-[color:var(--color-accent-2)] hover:bg-[var(--color-accent)]/25'

export function AccessSetupActions({
  state,
  onOpen,
  onRecheck,
  windows = settingsCopyPlatform() !== 'mac'
}: {
  state: SetupRowState
  onOpen: () => void
  onRecheck: () => void
  windows?: boolean
}): JSX.Element | null {
  if (state !== 'action') return null
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-2" data-access-actions>
      <span className={NOTE}>
        {windows
          ? osSettingsWhere('microphone', true)
          : 'Lets Métis type your dictation and watch the hold-to-talk key. Turn on Métis in System Settings › Privacy & Security › Accessibility.'}
      </span>
      <button type="button" onClick={onOpen} className={SOFT_BUTTON}>
        {openSettingsTitle(windows)}
      </button>
      <button type="button" onClick={onRecheck} className={SOFT_BUTTON}>
        Check again
      </button>
    </div>
  )
}

/** Opens the pane that fixes the Accessibility row (the helper on macOS, the microphone page on Windows), then re-reads. */
export async function openAccessPane(windows: boolean = settingsCopyPlatform() !== 'mac'): Promise<PlatformPermissions | null> {
  await window.toto.openPermissionHelper(windows ? 'microphone' : 'accessibility').catch(() => false)
  return await window.toto.getPermissions().catch(() => null)
}

/** Settings after the main process connected a signed-in CLI. Bounded: a slow probe must not hold the setup row. */
export async function freshCliSettings(waitMs = 8_000): Promise<PublicSettings | null> {
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), waitMs))
  return await Promise.race([window.toto.cliVerifySessions().catch(() => null), timeout])
}

/** Asks the lean on-device backup to try now, through the same backup action Settings uses (best effort). */
function retryOnDeviceSpeech(): void {
  void window.toto
    .speechPackState()
    .then((snapshot) => nudgeOnDeviceDownload(window.toto as never, snapshot as never))
    .catch(() => undefined)
}

export function AsrRowActions({
  row,
  productPackageMode,
  cloudCheckFailed,
  onRetry,
  onCloudRefresh
}: {
  row: SetupRow
  productPackageMode: string
  cloudCheckFailed: boolean
  onRetry: () => void
  onCloudRefresh: () => void
}): JSX.Element | null {
  if (row.key !== 'asr') return null
  return (
    <>
      {productPackageMode === 'legacy' && asrRowNeedsRetry(row) && (
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          <span className={NOTE}>Transcription files download when you first set up Métis. Check your connection.</span>
          <button type="button" onClick={onRetry} className={SOFT_BUTTON}>
            Try again
          </button>
        </div>
      )}
      {productPackageMode === 'lean' && row.retry && (
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          <button type="button" onClick={retryOnDeviceSpeech} className={SOFT_BUTTON}>
            Try again
          </button>
        </div>
      )}
      {productPackageMode === 'lean' && cloudCheckFailed && (
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          <button type="button" onClick={onCloudRefresh} className={SOFT_BUTTON}>
            Try Again
          </button>
        </div>
      )}
      {productPackageMode === 'legacy' && asrRowNeedsRepair(row) && (
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          <span className={NOTE}>Reinstall Métis with the official installer, then reopen it.</span>
          <button type="button" onClick={() => void window.toto.quit()} className={SOFT_BUTTON}>
            Quit Métis
          </button>
        </div>
      )}
    </>
  )
}
