/**
 * Bklit-inspired zero-dependency isomorphic SVG data visualization components for Metis Operator.
 *
 * Implements the Top 7 components from bklit.com/docs/components cleanly in pure TypeScript + SVG:
 *  1. Funnel Chart (multi-layer halo trapezoids, drop-off connectors, hover spotlight)
 *  2. Composed Chart (gradient bars + smooth cubic Bezier area/line + interactive crosshair)
 *  3. Ring Chart (concentric rounded-cap animated arcs + interactive center readout & legend)
 *  4. Waterfall Chart (floating gain/loss/total ROI bridge with dashed step connectors)
 *  5. Heatmap Chart (rounded-cell cohort intensity matrix + interactive level legend)
 *  6. Live Line Chart (smooth glowing streaming curve + pulsing beacon + scrub crosshair)
 *  7. Gauge Chart & Sparkline (220-deg notched arc gauge + gradient-area interactive sparkline)
 *
 * Pure SSR + browser SPA compatible. Zero DOM globals, zero inline `style=`, zero em dashes.
 */

function esc(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** Catmull-Rom to cubic Bezier smooth path through projected (x, y) points. */
function smoothPath(pts: Array<{ x: number; y: number }>, minY: number, maxY: number): string {
  if (!pts.length) return ''
  if (pts.length === 1) return `M${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}`
  const clampY = (y: number): number => Math.max(minY, Math.min(maxY, y))
  let d = `M${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}`
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)]
    const p1 = pts[i]
    const p2 = pts[i + 1]
    const p3 = pts[Math.min(pts.length - 1, i + 2)]
    const cp1x = p1.x + (p2.x - p0.x) / 6
    const cp1y = clampY(p1.y + (p2.y - p0.y) / 6)
    const cp2x = p2.x - (p3.x - p1.x) / 6
    const cp2y = clampY(p2.y - (p3.y - p1.y) / 6)
    d += ` C${cp1x.toFixed(1)},${cp1y.toFixed(1)} ${cp2x.toFixed(1)},${cp2y.toFixed(1)} ${p2.x.toFixed(1)},${p2.y.toFixed(1)}`
  }
  return d
}

// ============================================================================
// 1. BKLIT FUNNEL CHART (multi-layer halo trapezoids + hover spotlight)
// ============================================================================

export interface BklitFunnelStage {
  id: string
  label: string
  description: string
  count: number
  pctOfProvisioned?: number | null
  stepConversionPct: number | null
}

export function bklitFunnelChart(stages: BklitFunnelStage[], bottleneck: string | null): string {
  if (!stages.length) return '<div class="empty">No funnel data yet.</div>'
  const max = Math.max(1, ...stages.map((s) => s.count))
  const w = 520
  const stageH = 38
  const gap = 14
  const padY = 8
  const totalH = padY * 2 + stages.length * stageH + (stages.length - 1) * gap
  const maxBarW = 340
  const minBarW = 68
  const cx = w / 2

  const widths = stages.map((s) =>
    s.count <= 0 ? minBarW : Math.max(minBarW, Math.round(minBarW + (s.count / max) * (maxBarW - minBarW)))
  )

  const connectors = stages
    .slice(0, -1)
    .map((s, i) => {
      const y1 = padY + i * (stageH + gap) + stageH
      const y2 = y1 + gap
      const w1 = widths[i]
      const w2 = widths[i + 1]
      const pts = [
        `${(cx - w1 / 2).toFixed(1)},${y1}`,
        `${(cx + w1 / 2).toFixed(1)},${y1}`,
        `${(cx + w2 / 2).toFixed(1)},${y2}`,
        `${(cx - w2 / 2).toFixed(1)},${y2}`
      ].join(' ')
      const next = stages[i + 1]
      const convText = next.stepConversionPct != null ? `${next.stepConversionPct}%` : ''
      return `<polygon class="bk-funnel-flow" points="${pts}" />${
        convText
          ? `<text class="bk-funnel-conv" x="${cx.toFixed(1)}" y="${(y1 + gap / 2 + 3.5).toFixed(1)}" text-anchor="middle">${esc(convText)}</text>`
          : ''
      }`
    })
    .join('')

  const stageNodes = stages
    .map((s, i) => {
      const y = padY + i * (stageH + gap)
      const bw = widths[i]
      const x = cx - bw / 2
      const haloW = Math.min(w - 16, bw + 18)
      const haloX = cx - haloW / 2
      const conv =
        i === 0
          ? '100% baseline'
          : s.stepConversionPct != null
            ? `${s.stepConversionPct}% from ${stages[i - 1].label}`
            : 'no prior stage'
      const tip = `${s.label}: ${s.count.toLocaleString('en-US')} (${conv}) · ${s.description}`
      const provPct = s.pctOfProvisioned != null ? String(s.pctOfProvisioned) : i === 0 ? '100' : ''
      return `<g class="bk-funnel-stage stage-${i}${s.count === 0 ? ' is-zero' : ''}" data-bk-funnel-stage="${esc(s.id)}" data-stage-label="${esc(s.label)}" data-stage-count="${s.count}" data-stage-pct="${esc(provPct)}" data-stage-desc="${esc(s.description)}" data-bk-tip="${esc(tip)}" tabindex="0">
        <rect class="bk-funnel-halo" x="${haloX.toFixed(1)}" y="${y - 3}" width="${haloW.toFixed(1)}" height="${stageH + 6}" rx="12" />
        <rect class="bk-funnel-bar" x="${x.toFixed(1)}" y="${y}" width="${bw.toFixed(1)}" height="${stageH}" rx="9" />
        <text class="bk-funnel-lbl" x="10" y="${y + stageH / 2 + 4}">${esc(s.label)}</text>
        <text class="bk-funnel-val" x="${cx.toFixed(1)}" y="${y + stageH / 2 + 4.5}" text-anchor="middle">${esc(s.count.toLocaleString('en-US'))}</text>
        <text class="bk-funnel-pct" x="${w - 10}" y="${y + stageH / 2 + 4}" text-anchor="end">${esc(i === 0 ? '100%' : s.stepConversionPct != null ? `${s.stepConversionPct}%` : '-')}</text>
      </g>`
    })
    .join('')

  const bottle = bottleneck
    ? `<div class="imp-bottleneck" data-funnel-bottleneck><b>Top bottleneck:</b> ${esc(bottleneck)}</div>`
    : ''

  return `<div class="bk-funnel-wrap" data-bk-funnel>
    <svg class="bk-funnel-svg" viewBox="0 0 ${w} ${totalH}" role="img" aria-label="Change management adoption funnel">
      ${connectors}
      ${stageNodes}
    </svg>
    ${bottle}
  </div>`
}

// ============================================================================
// 2. BKLIT COMPOSED CHART (gradient bars + smooth area/line + hover crosshair)
// ============================================================================

export interface BklitComposedPoint {
  label: string
  bars: number
  line: number
  extra?: string
}

export function bklitComposedChart(
  points: BklitComposedPoint[],
  opts: { id: string; barLabel: string; lineLabel: string; ariaLabel: string }
): string {
  if (!points.length || points.every((p) => p.bars === 0 && p.line === 0)) {
    return '<div class="empty">No active users or messages in this window yet.</div>'
  }
  const w = 580
  const h = 196
  const padL = 36
  const padR = 36
  const padT = 16
  const padB = 26
  const plotW = w - padL - padR
  const plotH = h - padT - padB
  const maxBars = Math.max(1, ...points.map((p) => p.bars))
  const maxLine = Math.max(1, ...points.map((p) => p.line))
  const n = points.length
  const slotW = plotW / n
  const barGap = n > 45 ? 1 : n > 18 ? 2.5 : 5
  const barW = Math.max(2, Math.min(24, slotW - barGap))

  const barGradId = `bk-bar-${opts.id}`
  const areaGradId = `bk-area-${opts.id}`

  const gridLines = [0, 0.25, 0.5, 0.75, 1]
    .map((ratio) => {
      const y = padT + plotH * (1 - ratio)
      const valLeft = Math.round(maxBars * ratio)
      const valRight = Math.round(maxLine * ratio)
      const showTick = ratio === 0 || ratio === 0.5 || ratio === 1
      return `<line class="bk-grid-line" x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" />
        ${showTick ? `<text class="bk-axis-tick" x="${padL - 6}" y="${(y + 3).toFixed(1)}" text-anchor="end">${valLeft}</text>` : ''}
        ${showTick ? `<text class="bk-axis-tick bk-axis-tick-right" data-bk-right-tick x="${w - padR + 6}" y="${(y + 3).toFixed(1)}" text-anchor="start">${valRight}</text>` : ''}`
    })
    .join('')

  const linePts = points.map((p, i) => ({
    x: padL + i * slotW + slotW / 2,
    y: padT + plotH - (p.line / maxLine) * plotH
  }))
  const lineD = smoothPath(linePts, padT, padT + plotH)
  const firstPt = linePts[0]
  const lastPt = linePts[linePts.length - 1]
  const areaD = `${lineD} L${lastPt.x.toFixed(1)},${(padT + plotH).toFixed(1)} L${firstPt.x.toFixed(1)},${(padT + plotH).toFixed(1)} Z`

  const barsSvg = points
    .map((p, i) => {
      const cx = padL + i * slotW + slotW / 2
      const bh = p.bars > 0 ? Math.max(3, (p.bars / maxBars) * plotH) : 0
      const y = padT + plotH - bh
      return `<rect class="bk-comp-bar" data-bk-bar-idx="${i}" x="${(cx - barW / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="2.5" fill="url(#${barGradId})" />`
    })
    .join('')

  const hitCols = points
    .map((p, i) => {
      const x = padL + i * slotW
      const lp = linePts[i]
      const tip = `${p.label} · ${p.bars} ${opts.barLabel} · ${p.line} ${opts.lineLabel}${p.extra ? ` · ${p.extra}` : ''}`
      return `<rect class="bk-hit-col" data-bk-col="${i}" data-x="${lp.x.toFixed(1)}" data-y="${lp.y.toFixed(1)}" data-bk-tip="${esc(tip)}" x="${x.toFixed(1)}" y="${padT}" width="${slotW.toFixed(1)}" height="${plotH}" />`
    })
    .join('')

  const tickStep = n <= 7 ? 1 : n <= 31 ? 5 : 15
  const xTicks = points
    .map((p, i) => {
      if (i !== 0 && i !== n - 1 && i % tickStep !== 0) return ''
      const cx = padL + i * slotW + slotW / 2
      return `<text class="bk-axis-tick" x="${cx.toFixed(1)}" y="${h - 6}" text-anchor="middle">${esc(p.label)}</text>`
    })
    .join('')

  return `<div class="bk-composed-wrap" data-bk-composed>
    <svg class="bk-composed-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(opts.ariaLabel)}">
      <defs>
        <linearGradient id="${barGradId}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" class="bk-stop-bar-top" />
          <stop offset="100%" class="bk-stop-bar-bot" />
        </linearGradient>
        <linearGradient id="${areaGradId}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" class="bk-stop-area-top" />
          <stop offset="100%" class="bk-stop-area-bot" />
        </linearGradient>
      </defs>
      ${gridLines}
      <path class="bk-comp-area" d="${areaD}" fill="url(#${areaGradId})" />
      ${barsSvg}
      <path class="bk-comp-line" d="${lineD}" fill="none" />
      <line class="bk-crosshair" data-bk-crosshair x1="0" y1="${padT}" x2="0" y2="${padT + plotH}" hidden />
      <circle class="bk-focus-ring" data-bk-focus-ring cx="0" cy="0" r="7" hidden />
      <circle class="bk-focus-dot" data-bk-focus-dot cx="0" cy="0" r="3.6" hidden />
      ${hitCols}
      ${xTicks}
    </svg>
  </div>`
}

// ============================================================================
// 3. BKLIT RING CHART (concentric animated progress rings + interactive legend)
// ============================================================================

export interface BklitRingItem {
  id: string
  label: string
  pct: number | null
  valueText: string
  detail: string
  tone: 'accent' | 'live' | 'info'
}

export function bklitRingChart(
  items: BklitRingItem[],
  opts: { centerValue: string; centerLabel: string; ariaLabel: string }
): string {
  const size = 200
  const cx = size / 2
  const cy = size / 2
  const radii = [84, 67, 50]
  const strokeW = 10.5

  const arcs = items
    .slice(0, 3)
    .map((item, i) => {
      const r = radii[i]
      const circ = 2 * Math.PI * r
      const clamped = item.pct == null ? 0 : Math.max(0, Math.min(100, item.pct))
      const dashOffset = circ * (1 - clamped / 100)
      const tip = `${item.label}: ${item.valueText} (${item.detail})`
      return `<g class="bk-ring-group tone-${item.tone}" data-bk-ring-idx="${i}" data-bk-ring-val="${esc(item.valueText)}" data-bk-ring-lbl="${esc(item.label)}" data-bk-tip="${esc(tip)}" tabindex="0">
        <circle class="bk-ring-track" cx="${cx}" cy="${cy}" r="${r}" stroke-width="${strokeW}" />
        <circle class="bk-ring-arc" cx="${cx}" cy="${cy}" r="${r}" stroke-width="${strokeW}" stroke-dasharray="${circ.toFixed(1)}" stroke-dashoffset="${dashOffset.toFixed(1)}" transform="rotate(-90 ${cx} ${cy})" />
      </g>`
    })
    .join('')

  const legend = items
    .slice(0, 3)
    .map(
      (
        item,
        i
      ) => `<button type="button" class="bk-ring-leg-row tone-${item.tone}" data-bk-ring-leg="${i}" data-bk-ring-val="${esc(item.valueText)}" data-bk-ring-lbl="${esc(item.label)}">
        <i class="bk-ring-swatch"></i>
        <span class="bk-ring-leg-copy"><b>${esc(item.label)}</b><small>${esc(item.detail)}</small></span>
        <strong class="bk-ring-leg-num">${esc(item.valueText)}</strong>
      </button>`
    )
    .join('')

  return `<div class="bk-ring-card" data-bk-ring data-default-val="${esc(opts.centerValue)}" data-default-lbl="${esc(opts.centerLabel)}">
    <svg class="bk-ring-svg" viewBox="0 0 ${size} ${size}" role="img" aria-label="${esc(opts.ariaLabel)}">
      ${arcs}
      <text class="bk-ring-center-val" data-bk-ring-center-val x="${cx}" y="${cy + 2}" text-anchor="middle">${esc(opts.centerValue)}</text>
      <text class="bk-ring-center-lbl" data-bk-ring-center-lbl x="${cx}" y="${cy + 18}" text-anchor="middle">${esc(opts.centerLabel)}</text>
    </svg>
    <div class="bk-ring-legend">${legend}</div>
  </div>`
}

// ============================================================================
// 4. BKLIT WATERFALL CHART (ExCom Net Business Value & ROI Bridge)
// ============================================================================

export interface BklitWaterfallStep {
  label: string
  amount: number
  kind: 'gain' | 'loss' | 'total'
  formatted: string
  detail: string
}

export function bklitWaterfallChart(steps: BklitWaterfallStep[], opts: { ariaLabel: string }): string {
  if (!steps.length || steps.every((s) => s.amount === 0)) {
    return '<div class="empty">Configure blended hourly rate or replaced tool below to plot the ExCom Value Bridge.</div>'
  }
  const w = 520
  const h = 186
  const padL = 18
  const padR = 18
  const padT = 26
  const padB = 42
  const plotW = w - padL - padR
  const plotH = h - padT - padB

  // Compute running intervals
  let running = 0
  const bars = steps.map((s) => {
    if (s.kind === 'total') {
      return { ...s, from: 0, to: s.amount }
    }
    const from = running
    const to = running + s.amount
    running = to
    return { ...s, from, to }
  })

  const vals = [0, ...bars.flatMap((b) => [b.from, b.to])]
  const minV = Math.min(...vals)
  const maxV = Math.max(...vals)
  const span = Math.max(1, maxV - minV)
  const yOf = (v: number): number => padT + ((maxV - v) / span) * plotH
  const zeroY = yOf(0)

  const slotW = plotW / bars.length
  const bw = Math.min(72, slotW * 0.56)

  const connectors = bars
    .slice(0, -1)
    .map((b, i) => {
      const x1 = padL + i * slotW + slotW / 2 + bw / 2
      const x2 = padL + (i + 1) * slotW + slotW / 2 - bw / 2
      const y = yOf(b.to)
      return `<line class="bk-wf-conn" x1="${x1.toFixed(1)}" y1="${y.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y.toFixed(1)}" />`
    })
    .join('')

  const barNodes = bars
    .map((b, i) => {
      const cx = padL + i * slotW + slotW / 2
      const yTop = Math.min(yOf(b.from), yOf(b.to))
      const yBot = Math.max(yOf(b.from), yOf(b.to))
      const bh = Math.max(4, yBot - yTop)
      const roomBelow = h - 22 - yBot
      const valY = b.amount < 0 && b.kind !== 'total' && roomBelow >= 16 ? yBot + 13 : yTop - 6
      const tip = `${b.label}: ${b.formatted} · ${b.detail}`
      return `<g class="bk-wf-col kind-${b.kind}" data-bk-tip="${esc(tip)}" tabindex="0">
        <rect class="bk-wf-bar" x="${(cx - bw / 2).toFixed(1)}" y="${yTop.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="6" />
        <text class="bk-wf-val" x="${cx.toFixed(1)}" y="${valY.toFixed(1)}" text-anchor="middle">${esc(b.formatted)}</text>
        <text class="bk-wf-lbl" x="${cx.toFixed(1)}" y="${h - 10}" text-anchor="middle">${esc(b.label)}</text>
      </g>`
    })
    .join('')

  return `<div class="bk-wf-wrap" data-bk-waterfall>
    <svg class="bk-wf-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(opts.ariaLabel)}">
      <line class="bk-wf-zero" x1="${padL}" y1="${zeroY.toFixed(1)}" x2="${w - padR}" y2="${zeroY.toFixed(1)}" />
      ${connectors}
      ${barNodes}
    </svg>
  </div>`
}

// ============================================================================
// 5. BKLIT HEATMAP CHART (rounded-cell cohort matrix + interactive level legend)
// ============================================================================

export interface BklitHeatmapRow {
  label: string
  size: number
  cells: Array<number | null>
}

function heatLevel(pct: number | null): number {
  if (pct == null || pct <= 0) return 0
  if (pct < 25) return 1
  if (pct < 50) return 2
  if (pct < 75) return 3
  return 4
}

export function bklitHeatmapChart(
  rows: BklitHeatmapRow[],
  colLabels = ['Week 0', 'Week +1', 'Week +2', 'Week +3', 'Week +4', 'Week +5']
): string {
  if (!rows.length) return '<div class="empty">Not enough cohort history yet.</div>'
  const headerCols = colLabels.map((c) => `<th class="num">${esc(c)}</th>`).join('')
  const bodyRows = rows
    .map((r) => {
      const cells = r.cells
        .map((v, ci) => {
          if (v == null) return '<td class="bk-heat-td"><span class="bk-heat-cell lvl-empty">-</span></td>'
          const lvl = heatLevel(v)
          const retained = Math.round((v / 100) * r.size)
          const tip = `Cohort ${r.label} (${r.size} users) · ${colLabels[ci] || `W${ci}`}: ${v}% retained (${retained}/${r.size})`
          return `<td class="bk-heat-td"><span class="bk-heat-cell lvl-${lvl}" data-bk-heat-cell data-lvl="${lvl}" data-bk-tip="${esc(tip)}" tabindex="0">${v}%</span></td>`
        })
        .join('')
      return `<tr><td class="bk-heat-row-lbl">${esc(r.label)}</td><td class="num muted">${r.size}</td>${cells}</tr>`
    })
    .join('')

  const legendSwatches = [0, 1, 2, 3, 4]
    .map(
      (lvl) =>
        `<button type="button" class="bk-heat-swatch lvl-${lvl}" data-bk-heat-lvl="${lvl}" aria-label="Highlight level ${lvl}"></button>`
    )
    .join('')

  return `<div class="bk-heat-wrap" data-bk-heatmap>
    <div class="bk-heat-legend">
      <span class="muted">Less</span>
      ${legendSwatches}
      <span class="muted">More</span>
    </div>
    <div class="imp-table-wrap">
      <table class="bk-heat-table" data-impact-cohorts>
        <thead><tr><th>Cohort week</th><th class="num">Size</th>${headerCols}</tr></thead>
        <tbody>${bodyRows}</tbody>
      </table>
    </div>
  </div>`
}

// ============================================================================
// 6. BKLIT LIVE LINE CHART (glowing stream curve + pulsing beacon + crosshair)
// ============================================================================

export function bklitLiveLineChart(
  values: number[],
  opts: { id: string; unitLabel: string; ariaLabel: string; labels?: string[] }
): string {
  const w = 360
  const h = 92
  const padL = 8
  const padR = 14
  const padT = 12
  const padB = 12
  const plotW = w - padL - padR
  const plotH = h - padT - padB
  const gradId = `bk-live-${opts.id}`

  const series = values.length ? values : [0, 0]
  const max = Math.max(1, ...series)
  const avg = series.reduce((a, b) => a + b, 0) / series.length
  const step = series.length > 1 ? plotW / (series.length - 1) : plotW
  const pts = series.map((v, i) => ({
    x: padL + i * step,
    y: padT + plotH - (v / max) * plotH
  }))
  const lineD = smoothPath(pts, padT, padT + plotH)
  const last = pts[pts.length - 1]
  const first = pts[0]
  const areaD = `${lineD} L${last.x.toFixed(1)},${(padT + plotH).toFixed(1)} L${first.x.toFixed(1)},${(padT + plotH).toFixed(1)} Z`
  const avgY = padT + plotH - (avg / max) * plotH

  const slotW = plotW / Math.max(1, series.length)
  const hitCols = series
    .map((v, i) => {
      const p = pts[i]
      const lbl = opts.labels?.[i] ?? `Bucket ${i + 1}`
      const tip = `${lbl}: ${v} ${opts.unitLabel}`
      return `<rect class="bk-hit-col" data-bk-col="${i}" data-x="${p.x.toFixed(1)}" data-y="${p.y.toFixed(1)}" data-bk-tip="${esc(tip)}" x="${Math.max(padL, p.x - slotW / 2).toFixed(1)}" y="${padT}" width="${slotW.toFixed(1)}" height="${plotH}" />`
    })
    .join('')

  return `<div class="bk-live-wrap" data-bk-live-chart>
    <svg class="bk-live-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(opts.ariaLabel)}">
      <defs>
        <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" class="bk-stop-live-top" />
          <stop offset="100%" class="bk-stop-live-bot" />
        </linearGradient>
      </defs>
      <line class="bk-live-avg" x1="${padL}" y1="${avgY.toFixed(1)}" x2="${w - padR}" y2="${avgY.toFixed(1)}" />
      <path class="bk-live-area" d="${areaD}" fill="url(#${gradId})" />
      <path class="bk-live-line" d="${lineD}" fill="none" />
      <circle class="bk-beacon-halo" cx="${last.x.toFixed(1)}" cy="${last.y.toFixed(1)}" r="7" />
      <circle class="bk-beacon-dot" cx="${last.x.toFixed(1)}" cy="${last.y.toFixed(1)}" r="3.4" />
      <line class="bk-crosshair" data-bk-crosshair x1="0" y1="${padT}" x2="0" y2="${padT + plotH}" hidden />
      <circle class="bk-focus-dot" data-bk-focus-dot cx="0" cy="0" r="3.4" hidden />
      ${hitCols}
    </svg>
  </div>`
}

// ============================================================================
// 7A. BKLIT GAUGE CHART (220-deg notched arc dial + center KPI)
// ============================================================================

export function bklitGaugeChart(
  pct: number | null,
  opts: { label: string; subLabel: string; ariaLabel: string; valueOverride?: string }
): string {
  const w = 220
  const h = 136
  const cx = 110
  const cy = 104
  const r = 74
  const startDeg = 160
  const sweepDeg = 220
  const polar = (deg: number, rad: number): { x: number; y: number } => {
    const a = (deg * Math.PI) / 180
    return { x: cx + rad * Math.cos(a), y: cy + rad * Math.sin(a) }
  }
  const arcPath = (fromDeg: number, toDeg: number): string => {
    const s = polar(fromDeg, r)
    const e = polar(toDeg, r)
    const large = toDeg - fromDeg > 180 ? 1 : 0
    return `M${s.x.toFixed(1)},${s.y.toFixed(1)} A${r},${r} 0 ${large} 1 ${e.x.toFixed(1)},${e.y.toFixed(1)}`
  }
  const clamped = pct == null ? 0 : Math.max(0, Math.min(100, pct))
  const activeDeg = startDeg + (clamped / 100) * sweepDeg
  const tipPt = polar(activeDeg, r)
  const ticks = Array.from({ length: 11 }, (_, i) => {
    const deg = startDeg + (i / 10) * sweepDeg
    const p1 = polar(deg, r + 10)
    const p2 = polar(deg, r + 14)
    return `<line class="bk-gauge-tick" x1="${p1.x.toFixed(1)}" y1="${p1.y.toFixed(1)}" x2="${p2.x.toFixed(1)}" y2="${p2.y.toFixed(1)}" />`
  }).join('')
  const displayVal = opts.valueOverride ?? (pct == null ? 'n/a' : `${Math.round(pct)}%`)
  const tip = `${opts.label}: ${displayVal} · ${opts.subLabel}`

  return `<div class="bk-gauge-wrap" data-bk-gauge data-bk-tip="${esc(tip)}" tabindex="0">
    <svg class="bk-gauge-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(opts.ariaLabel)}">
      ${ticks}
      <path class="bk-gauge-track" d="${arcPath(startDeg, startDeg + sweepDeg)}" fill="none" />
      ${clamped > 0 ? `<path class="bk-gauge-fill" d="${arcPath(startDeg, activeDeg)}" fill="none" />` : ''}
      ${clamped > 0 ? `<circle class="bk-gauge-tip" cx="${tipPt.x.toFixed(1)}" cy="${tipPt.y.toFixed(1)}" r="4.5" />` : ''}
      <text class="bk-gauge-val" x="${cx}" y="${cy - 8}" text-anchor="middle">${esc(displayVal)}</text>
      <text class="bk-gauge-lbl" x="${cx}" y="${cy + 10}" text-anchor="middle">${esc(opts.label)}</text>
      <text class="bk-gauge-sub" x="${cx}" y="${cy + 24}" text-anchor="middle">${esc(opts.subLabel)}</text>
    </svg>
  </div>`
}

// ============================================================================
// 7B. BKLIT SPARKLINE (smooth gradient area + interactive hover scrub)
// ============================================================================

export function bklitSparkline(
  values: number[],
  opts: { id: string; unitLabel?: string; labels?: string[]; w?: number; h?: number }
): string {
  const w = opts.w ?? 220
  const h = opts.h ?? 54
  if (!values.length || values.every((v) => v === 0)) {
    return `<svg class="spark bk-spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><line x1="0" y1="${h / 2}" x2="${w}" y2="${h / 2}" stroke="var(--hair)" stroke-dasharray="3 3" /></svg>`
  }
  const padY = 6
  const plotH = h - padY * 2
  const max = Math.max(...values, 1)
  const step = values.length > 1 ? w / (values.length - 1) : w
  const pts = values.map((v, i) => ({ x: i * step, y: padY + plotH - (v / max) * plotH }))
  const lineD = smoothPath(pts, padY, padY + plotH)
  const last = pts[pts.length - 1]
  const areaD = `${lineD} L${last.x.toFixed(1)},${h} L0,${h} Z`
  const gradId = `bk-sp-${opts.id}`
  const slotW = w / Math.max(1, values.length)
  const hitCols = values
    .map((v, i) => {
      const p = pts[i]
      const lbl = opts.labels?.[i] ?? `#${i + 1}`
      const tip = `${lbl}: ${v}${opts.unitLabel ? ` ${opts.unitLabel}` : ''}`
      return `<rect class="bk-hit-col" data-bk-col="${i}" data-x="${p.x.toFixed(1)}" data-y="${p.y.toFixed(1)}" data-bk-tip="${esc(tip)}" x="${Math.max(0, p.x - slotW / 2).toFixed(1)}" y="0" width="${slotW.toFixed(1)}" height="${h}" />`
    })
    .join('')

  return `<svg class="spark bk-spark" data-bk-spark viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
    <defs>
      <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" class="bk-stop-spark-top" />
        <stop offset="100%" class="bk-stop-spark-bot" />
      </linearGradient>
    </defs>
    <path class="bk-spark-area" d="${areaD}" fill="url(#${gradId})" />
    <path class="bk-spark-line" d="${lineD}" fill="none" />
    <circle class="bk-spark-end" cx="${last.x.toFixed(1)}" cy="${last.y.toFixed(1)}" r="2.8" />
    <line class="bk-crosshair" data-bk-crosshair x1="0" y1="0" x2="0" y2="${h}" hidden />
    <circle class="bk-focus-dot" data-bk-focus-dot cx="0" cy="0" r="3" hidden />
    ${hitCols}
  </svg>`
}
