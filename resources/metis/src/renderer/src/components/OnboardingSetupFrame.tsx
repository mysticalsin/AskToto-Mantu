/**
 * OnboardingSetupFrame.tsx: the layout of onboarding's "Your setup" scene. The rows scroll only when a short
 * window cannot hold them; the heading and the Continue footer never scroll away, so Continue is always on screen
 * (1280x720 and up) without the person hunting for it. Pinned by OnboardingSetupFrame.browser.test.ts.
 */
import type { ReactNode } from 'react'

/** One setup row: one line of icon, name, status; an action or hint only when the row needs one. */
export const SETUP_ROW_CLASS = 'glass-strong fade-up flex items-start gap-2.5 rounded-[10px] px-3 py-1.5 text-left'

export function SetupFrame({ children }: { children: ReactNode }): JSX.Element {
  return (
    <div
      key="setup"
      className="scene-enter flex max-h-[calc(100vh-72px)] w-full max-w-[440px] flex-col items-center gap-2"
      data-setup-scene
    >
      <h2 className="m-0 shrink-0 text-[18px] font-semibold text-[color:var(--color-ink)]">Your setup</h2>
      {children}
    </div>
  )
}

export function SetupRows({ children }: { children: ReactNode }): JSX.Element {
  return (
    <div className="flex min-h-0 w-full flex-col gap-1.5 overflow-y-auto" data-setup-rows>
      {children}
    </div>
  )
}

/** Label on the badge row. The status takes the next full line so a long error cannot run under the badge. */
export function SetupStatusLine({ label, detail }: { label: string; detail?: string }): JSX.Element {
  return (
    <div className="flex w-full min-w-0 flex-wrap items-baseline gap-x-2">
      <p className="m-0 shrink-0 text-[13px] text-[color:var(--color-ink)]">{label}</p>
      {detail ? (
        <p
          className="m-0 min-w-0 basis-full break-words text-[11px] leading-snug text-[color:var(--color-ink-3)]"
          data-setup-status=""
        >
          {detail}
        </p>
      ) : null}
    </div>
  )
}

export function SetupFooter({ children }: { children: ReactNode }): JSX.Element {
  return (
    <div className="flex shrink-0 items-center gap-2 py-2" data-setup-footer>
      {children}
    </div>
  )
}
