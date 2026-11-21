/**
 * OnDeviceRetiredNotice.tsx — the way out for a profile that once chose on-device processing.
 *
 * Main refuses every meeting job for such a profile (main/on-device-intent.ts), so the top of Settings → AI says
 * so in one plain notice. "Use Company AI instead" asks once, then writes the retired flags off through the
 * ordinary settings write for the keys no policy pins; "Keep paused" changes nothing and the notice stays. With
 * every held key pinned by a managed policy the switch is disabled.
 */
import { useCallback, useEffect, useState } from 'react'
import type { PublicSettings } from '@shared/ipc'
import {
  type OnDeviceKey,
  ON_DEVICE_MANAGED_COPY,
  ON_DEVICE_RETIRED_NOTICE,
  onDeviceSwitchPatch,
  onDeviceUnlockedKeys
} from '@shared/on-device-exit'

// The two dialog buttons share one class so neither reads as the default choice.
const dialogButtonCls =
  'no-drag focus-ring rounded-md bg-white/[0.08] px-3 py-1.5 text-[12px] font-semibold text-[color:var(--cl-foreground)] hover:bg-white/[0.14]'
const noticeButtonCls =
  'no-drag focus-ring rounded-md bg-white/[0.08] px-3 py-1.5 text-[12px] font-semibold text-[color:var(--cl-foreground)] hover:bg-white/[0.14] disabled:cursor-not-allowed disabled:opacity-50'

export function OnDeviceRetiredNoticeView({
  managed,
  confirming,
  onSwitch,
  onConfirm,
  onCancel
}: {
  managed: boolean
  confirming: boolean
  onSwitch: () => void
  onConfirm: () => void
  onCancel: () => void
}): JSX.Element {
  return (
    <section
      aria-label="On-device processing"
      className="flex flex-col gap-2 rounded-xl border border-[var(--cl-border)] bg-white/[0.03] px-3.5 py-3"
    >
      <p role="status" className="m-0 text-[13px] leading-snug text-[color:var(--cl-foreground)]">
        {ON_DEVICE_RETIRED_NOTICE}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={noticeButtonCls} disabled={managed} onClick={onSwitch}>
          Use Company AI instead
        </button>
        <button type="button" className={noticeButtonCls}>
          Keep paused
        </button>
        {managed && (
          <span className="text-[11px] text-[color:var(--cl-muted-foreground)]">{ON_DEVICE_MANAGED_COPY}</span>
        )}
      </div>
      {confirming && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/55 p-4" role="presentation">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="on-device-switch-title"
            className="w-full max-w-sm rounded-xl border border-white/15 bg-zinc-900 p-5 text-white shadow-2xl"
          >
            <h2 id="on-device-switch-title" className="text-base font-semibold">
              Use Company AI instead?
            </h2>
            <p className="mt-3 text-sm leading-6 text-white/80">Your meetings will be processed by Company AI.</p>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" className={dialogButtonCls} onClick={onCancel}>
                Cancel
              </button>
              <button type="button" className={dialogButtonCls} onClick={onConfirm}>
                Switch
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}

/** Shown only while main reports that the stored profile chose on-device processing. */
export function OnDeviceRetiredNotice({
  settings,
  patch
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => void | Promise<void>
}): JSX.Element | null {
  const [held, setHeld] = useState<OnDeviceKey[]>([])
  const [confirming, setConfirming] = useState(false)
  const refresh = useCallback(async (): Promise<void> => {
    try {
      setHeld(await window.toto.onDeviceIntent())
    } catch {
      // Unknown means no notice; main still refuses the job and says why where the refusal shows.
    }
  }, [])
  useEffect(() => {
    void refresh()
  }, [refresh])
  if (held.length === 0) return null
  // Only the held keys no policy pins can be written; with none left, the organisation holds the choice.
  const unlocked = onDeviceUnlockedKeys(held, settings.managedKeys)
  return (
    <OnDeviceRetiredNoticeView
      managed={unlocked.length === 0}
      confirming={confirming}
      onSwitch={() => setConfirming(true)}
      onCancel={() => setConfirming(false)}
      onConfirm={() => {
        setConfirming(false)
        void Promise.resolve(patch(onDeviceSwitchPatch(settings, unlocked))).then(refresh)
      }}
    />
  )
}
