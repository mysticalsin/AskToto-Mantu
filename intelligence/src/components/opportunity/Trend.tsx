import type { TrendPoint } from '../../lib/opportunity/coaching'

const SHOWN = 30

/**
 * A thin trend line for per-call values, oldest first. Axes are recessive, the latest value is labelled directly,
 * an optional dashed reference line shows the threshold the focus rules use, and fewer than two points render a
 * sentence instead of a chart.
 */
export function Trend({
  title,
  points: all,
  format,
  reference,
  referenceLabel,
  max
}: {
  title: string
  points: TrendPoint[]
  format: (v: number) => string
  reference?: number
  referenceLabel?: string
  max?: number
}) {
  // Every analysed call adds a dot; past thirty they are noise and make a slow page.
  const points = all.slice(-SHOWN)
  const W = 260
  const H = 64
  const pad = 6
  const top = Math.max(max ?? 0, ...points.map((p) => p.value), reference ?? 0) || 1
  const x = (i: number) => pad + (points.length === 1 ? (W - 2 * pad) / 2 : (i / (points.length - 1)) * (W - 2 * pad))
  const y = (v: number) => H - pad - (v / top) * (H - 2 * pad)
  const last = points[points.length - 1]
  return (
    <div className="rounded-lg border border-white/5 bg-black/20 p-3">
      <div className="flex items-baseline justify-between gap-2">
        <div className="text-xs font-medium text-white/70">{title}</div>
        {last && <div className="text-sm font-semibold tabular-nums text-white/90">{format(last.value)}</div>}
      </div>
      {points.length < 2 ? (
        <div className="mt-2 text-xs text-white/60">
          {points.length === 0 ? 'No measured calls yet.' : 'One measured call so far; a trend needs at least two.'}
        </div>
      ) : (
        <svg viewBox={`0 0 ${W} ${H}`} className="mt-2 block w-full" role="img" aria-label={`${title}, ${points.length} call${points.length === 1 ? '' : 's'}`}>
          {reference !== undefined && (
            <line x1={pad} x2={W - pad} y1={y(reference)} y2={y(reference)} stroke="rgba(255,255,255,0.25)" strokeDasharray="3,3" vectorEffect="non-scaling-stroke" />
          )}
          <path
            d={points.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ')}
            fill="none"
            stroke="var(--color-mantu-light)"
            strokeWidth={1.5}
            vectorEffect="non-scaling-stroke"
          />
          {points.map((p, i) => (
            <circle key={p.file} cx={x(i)} cy={y(p.value)} r={2.5} fill="var(--color-mantu-light)">
              <title>{`${p.date} · ${p.title}: ${format(p.value)}`}</title>
            </circle>
          ))}
        </svg>
      )}
      {reference !== undefined && referenceLabel && <div className="mt-1 text-xs text-white/60">Dashed: {referenceLabel}</div>}
    </div>
  )
}
