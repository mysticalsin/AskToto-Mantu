import { Bug, X } from 'lucide-react'
import { ReporterForm, type ReporterOpenKind } from '../feedback/ReporterForm'

/** Prominent top-header button visible on all 11 Settings sections. */
export function SettingsReportHeaderButton({ onClick }: { onClick: () => void }): JSX.Element {
  return (
    <button
      type="button"
      data-settings-report-issue="header"
      aria-label="Report an issue or suggest a feature"
      onClick={onClick}
      className="no-drag cl-focus ml-auto flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-[var(--cl-primary)]/40 bg-[var(--cl-primary-soft)] px-2.5 text-[11px] font-medium text-[color:var(--color-accent-text)] transition-colors hover:bg-[var(--cl-primary)]/20"
    >
      <Bug size={12} className="shrink-0" />
      <span>Report issue</span>
    </button>
  )
}

/** Pinned footer button at the bottom of the Settings left sidebar rail. */
export function SettingsReportSidebarFooter({ onClick }: { onClick: () => void }): JSX.Element {
  return (
    <div className="shrink-0 border-t border-[var(--cl-border)] p-2">
      <button
        type="button"
        data-settings-report-issue="sidebar"
        aria-label="Report an issue or suggest a feature"
        onClick={onClick}
        className="no-drag cl-focus flex w-full items-center gap-2 rounded-[8px] border border-[var(--cl-primary)]/35 bg-[var(--cl-primary-soft)] px-2.5 py-1.5 text-left text-[12px] font-medium text-[color:var(--color-accent-text)] transition-colors hover:bg-[var(--cl-primary)]/20"
      >
        <Bug size={14} className="shrink-0" />
        <span className="truncate">Report issue / idea</span>
      </button>
    </div>
  )
}

/** Inline modal overlay rendered inside Settings so users can report an issue or suggest a feature from any section. */
export function SettingsReportModal({ kind, onClose }: { kind: ReporterOpenKind; onClose: () => void }): JSX.Element {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Report an issue or suggest a feature"
      data-settings-report-modal="open"
      className="no-drag absolute inset-0 z-20 flex items-start justify-center overflow-y-auto bg-[var(--cl-background)]/80 p-5 backdrop-blur-sm"
    >
      <div className="w-full max-w-[560px] rounded-[14px] border border-[var(--cl-border)] bg-[var(--cl-background)] p-5 shadow-lg">
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Bug size={15} className="shrink-0 text-[color:var(--color-accent-text)]" />
            <h2 className="m-0 text-[13px] font-semibold text-[color:var(--cl-foreground)]">
              Report an issue or suggest a feature
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close report dialog"
            className="no-drag cl-focus flex size-7 shrink-0 items-center justify-center rounded-md text-[color:var(--cl-muted-foreground)] hover:bg-white/[0.06] hover:text-[color:var(--cl-foreground)]"
          >
            <X size={15} />
          </button>
        </div>
        <ReporterForm initialKind={kind} onCancel={onClose} />
      </div>
    </div>
  )
}
