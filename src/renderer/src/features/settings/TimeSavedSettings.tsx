import { Timer } from 'lucide-react'
import type { PublicSettings } from '@shared/ipc'
import { timeSavedFromTotals } from '@shared/time-saved'
import { TimeSavedView } from '../../components/TimeSavedView'
import { ManagedNote } from '../../ui/ManagedChip'
import { Section } from '../../ui/Section'

function TimeSavedNumberRow({
  label,
  value,
  min,
  max,
  step,
  suffix,
  disabled,
  onChange
}: {
  label: string
  value: number
  min: number
  max: number
  step: number
  suffix: string
  disabled: boolean
  onChange: (v: number) => void
}): JSX.Element {
  return (
    <label className="flex items-center justify-between gap-3 py-1">
      <span className="text-[12px] text-[color:var(--cl-foreground)]">{label}</span>
      <span className="flex items-center gap-2">
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(Number(e.target.value))}
          className="no-drag h-1 w-32 cursor-pointer accent-[var(--cl-primary)] disabled:cursor-not-allowed"
        />
        <span className="w-14 shrink-0 text-right text-[12px] tabular-nums text-[color:var(--cl-muted-foreground)]">
          {value}
          {suffix}
        </span>
      </span>
    </label>
  )
}

export function TimeSavedSettings({
  settings,
  patch
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => void
}): JSX.Element {
  const a = settings.timeSaved
  const saved = timeSavedFromTotals(settings.usageStats, a)
  const locked = settings.managedKeys?.includes('timeSaved') ?? false
  const setAssumption = (next: Partial<typeof a>): void => patch({ timeSaved: { ...a, ...next } })
  return (
    <Section title="Time saved" icon={Timer}>
      <TimeSavedView meetingWriteupMinutes={saved.savedMinutes} meetingCount={saved.meetings} />
      <div className="cl-card px-3.5 py-3">
        <div className="mb-2 text-[11px] font-medium uppercase tracking-wide text-[color:var(--cl-muted-foreground)]">
          Meeting-note assumption
        </div>
        {saved.meetings === 0 ? (
          <div className="text-[12px] text-[color:var(--cl-muted-foreground)]">
            Summarize your first meeting and the write-up estimate shows up here.
          </div>
        ) : (
          <>
            <ManagedNote locked={locked} />
            <div className="flex flex-col gap-0.5">
              <TimeSavedNumberRow
                label="Write-up time, as % of the meeting"
                value={Math.round(a.writeupRatio * 100)}
                min={0}
                max={60}
                step={5}
                suffix="%"
                disabled={locked}
                onChange={(v) => setAssumption({ writeupRatio: v / 100 })}
              />
              <TimeSavedNumberRow
                label="Minimum credited per meeting"
                value={a.floorMin}
                min={0}
                max={30}
                step={1}
                suffix=" min"
                disabled={locked}
                onChange={(v) => setAssumption({ floorMin: v, capMin: Math.max(v, a.capMin) })}
              />
              <TimeSavedNumberRow
                label="Maximum credited per meeting"
                value={Math.max(a.floorMin, a.capMin)}
                min={5}
                max={90}
                step={5}
                suffix=" min"
                disabled={locked}
                onChange={(v) => setAssumption({ capMin: v, floorMin: Math.min(v, a.floorMin) })}
              />
            </div>
            <div className="mt-2 text-[11px] text-[color:var(--cl-muted-foreground)]">
              The minimum stays at or below the maximum.
            </div>
            <div className="mt-2 text-[11px] text-[color:var(--cl-muted-foreground)]">
              Currently crediting ~{saved.perMeetingAvgMin} min of write-up avoided per meeting. This is an estimate,
              not a measured figure.
            </div>
          </>
        )}
      </div>
    </Section>
  )
}
