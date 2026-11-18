import { LIVE_COACH_COPY } from '@shared/live-coach/copy'

const TARGET_FROM = 35
const TARGET_TO = 50

/** How much of the last five minutes the user talked, against the 35 to 50% target. `null` means too early to say; `idle` is false while the coach is paused. */
export function TalkBar({ youShare, idle = true }: { youShare: number | null; idle?: boolean }): JSX.Element {
  const percent = youShare === null ? null : Math.round(youShare * 100)
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2 text-[13px] text-[color:var(--color-ink)]">
        <span className="font-medium">{LIVE_COACH_COPY.headings.talkTime}</span>
        {percent !== null && <span>{LIVE_COACH_COPY.strip.you.replace('{p}', String(percent))}</span>}
      </div>
      <div aria-hidden="true" className="relative h-2.5 overflow-hidden rounded-full bg-white/10">
        <div
          data-zone="target"
          style={{ left: `${TARGET_FROM}%`, width: `${TARGET_TO - TARGET_FROM}%` }}
          className="absolute inset-y-0 bg-white/20"
        />
        {percent !== null && (
          <div
            style={{ width: `${Math.min(percent, 100)}%` }}
            className="absolute inset-y-0 left-0 rounded-full bg-[var(--cl-primary)] opacity-80"
          />
        )}
      </div>
      <p className="text-[12px] text-[color:var(--color-ink-2)]">{LIVE_COACH_COPY.talkTarget}</p>
      {percent === null && idle && (
        <p className="text-[12px] text-[color:var(--color-ink-2)]">{LIVE_COACH_COPY.idle}</p>
      )}
    </div>
  )
}
