import { CallTypeControl } from './CallTypeControl'

/** One meeting in a record page's timeline: the open button, then the call-type chip (outside the button). */
export function MeetingTimelineRow({
  file,
  date,
  title,
  onOpen
}: {
  file: string
  date?: string
  title?: string
  onOpen?: (file: string) => void
}): JSX.Element {
  return (
    <div className="flex items-center gap-1">
      <button
        type="button"
        onClick={() => onOpen?.(file)}
        disabled={!onOpen}
        className="no-drag focus-ring flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1 text-left hover:bg-white/[0.06] disabled:pointer-events-none disabled:opacity-60"
      >
        <span className="shrink-0 text-[10px] text-[color:var(--color-ink-3)]">
          {date ? new Date(date).toLocaleDateString() : ''}
        </span>
        <span className="min-w-0 flex-1 truncate text-[12px] text-[color:var(--color-ink-2)]">{title || file}</span>
      </button>
      <CallTypeControl file={file} />
    </div>
  )
}
