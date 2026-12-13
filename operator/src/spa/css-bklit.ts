/**
 * Styling for the Top 7 Bklit-inspired data visualization components.
 * Uses only design-system CSS tokens (zero hex literals, zero inline styles,
 * full light + dark theme parity, and reduced-motion support).
 */
export const BKLIT_CSS = `
/* Shared glassmorphic chart tooltip (Mantu Deep Plum instrument readout) */
.bk-tooltip {
  position: fixed;
  z-index: 95;
  pointer-events: none;
  max-width: 300px;
  padding: 8px 12px;
  border-radius: 10px;
  font: 600 11.5px/1.4 var(--font-body);
  color: var(--mantu-tip-ink);
  background: var(--mantu-tip-bg);
  backdrop-filter: blur(12px);
  border: 1px solid var(--mantu-tip-border);
  box-shadow: var(--shadow);
  transition: opacity 0.1s ease;
}
.bk-tooltip[hidden] { display: none !important; }

/* Shared crosshair & focus dot */
.bk-grid-line { stroke: var(--hair); stroke-dasharray: 3 4; stroke-width: 1; }
.bk-axis-tick { fill: var(--ink3); font: 500 9.5px var(--mono); }
.bk-axis-tick-right { fill: var(--live); font-weight: 600; }
.bk-crosshair { stroke: color-mix(in srgb, var(--accent) 55%, var(--ink3)); stroke-width: 1; stroke-dasharray: 3 3; pointer-events: none; }
.bk-focus-ring { fill: color-mix(in srgb, var(--live) 22%, transparent); pointer-events: none; }
.bk-focus-dot { fill: var(--live); stroke: var(--surface); stroke-width: 1.6; pointer-events: none; }
.bk-crosshair[hidden], .bk-focus-ring[hidden], .bk-focus-dot[hidden] { display: none; }
.bk-hit-col { fill: transparent; cursor: crosshair; }

/* 1. Funnel Chart */
.bk-funnel-wrap { display: flex; flex-direction: column; gap: 10px; margin-top: 6px; }
.bk-funnel-svg { width: 100%; height: auto; display: block; overflow: visible; }
.bk-funnel-flow { fill: color-mix(in srgb, var(--accent) 10%, transparent); transition: opacity 0.18s ease; }
.bk-funnel-conv { fill: var(--ink3); font: 600 9.5px var(--mono); pointer-events: none; }
.bk-funnel-stage { cursor: pointer; transition: opacity 0.18s ease, transform 0.18s ease; }
.bk-funnel-wrap.is-hovering .bk-funnel-stage { opacity: 0.34; }
.bk-funnel-wrap.is-hovering .bk-funnel-stage.is-active { opacity: 1; }
.bk-funnel-halo { fill: color-mix(in srgb, var(--accent) 12%, transparent); transition: fill 0.18s ease; }
.bk-funnel-stage.is-active .bk-funnel-halo { fill: color-mix(in srgb, var(--accent) 24%, transparent); }
.bk-funnel-bar { fill: var(--chart-scale-05); }
.bk-funnel-stage.stage-1 .bk-funnel-bar { fill: var(--chart-scale-04); }
.bk-funnel-stage.stage-2 .bk-funnel-bar { fill: var(--chart-scale-03); }
.bk-funnel-stage.stage-3 .bk-funnel-bar { fill: var(--info); }
.bk-funnel-stage.stage-4 .bk-funnel-bar { fill: var(--live); }
.bk-funnel-stage.is-zero .bk-funnel-bar { fill: var(--surface-2); stroke: var(--hair); stroke-dasharray: 3 3; }
.bk-funnel-lbl { fill: var(--ink); font: 600 11.5px var(--font-body); pointer-events: none; }
.bk-funnel-val { fill: var(--accent-ink); font: 700 12.5px var(--mono); pointer-events: none; }
.bk-funnel-stage.is-zero .bk-funnel-val { fill: var(--ink3); }
.bk-funnel-pct { fill: var(--ink2); font: 600 10.5px var(--mono); pointer-events: none; }

/* 2. Composed Chart */
.bk-composed-wrap { margin-top: 6px; }
.bk-composed-svg { width: 100%; height: auto; display: block; }
.bk-stop-bar-top { stop-color: var(--accent); stop-opacity: 0.78; }
.bk-stop-bar-bot { stop-color: var(--accent); stop-opacity: 0.16; }
.bk-stop-area-top { stop-color: var(--live); stop-opacity: 0.24; }
.bk-stop-area-bot { stop-color: var(--live); stop-opacity: 0.0; }
.bk-comp-bar { transition: opacity 0.14s ease; }
.bk-composed-wrap.is-scrubbing .bk-comp-bar { opacity: 0.45; }
.bk-composed-wrap.is-scrubbing .bk-comp-bar.is-active { opacity: 1; }
.bk-comp-line { stroke: var(--live); stroke-width: 2.2; stroke-linecap: round; stroke-linejoin: round; pointer-events: none; }
.bk-comp-area { pointer-events: none; }

/* 3. Ring Chart */
.bk-ring-card {
  display: grid; grid-template-columns: 184px minmax(0, 1fr);
  gap: 16px; align-items: center; margin-top: 8px;
}
.bk-ring-svg { width: 184px; height: 184px; display: block; margin: 0 auto; }
.bk-ring-track { fill: none; stroke: var(--data-track); }
.bk-ring-arc {
  fill: none; stroke-linecap: round;
  transition: stroke-dashoffset 0.65s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.18s ease, stroke-width 0.18s ease;
}
.bk-ring-group { cursor: pointer; transition: opacity 0.18s ease; }
.bk-ring-group.tone-accent .bk-ring-arc { stroke: var(--accent); }
.bk-ring-group.tone-live .bk-ring-arc { stroke: var(--live); }
.bk-ring-group.tone-info .bk-ring-arc { stroke: var(--info); }
.bk-ring-card.is-hovering .bk-ring-group { opacity: 0.24; }
.bk-ring-card.is-hovering .bk-ring-group.is-active { opacity: 1; }
.bk-ring-center-val { fill: var(--ink); font: 700 18px var(--mono); }
.bk-ring-center-lbl { fill: var(--ink3); font: 600 9px var(--font-body); text-transform: uppercase; letter-spacing: 0.06em; }
.bk-ring-legend { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.bk-ring-leg-row {
  display: grid; grid-template-columns: 10px minmax(0, 1fr) auto;
  gap: 10px; align-items: center; text-align: left;
  padding: 8px 10px; border-radius: var(--radius-control);
  border: 1px solid var(--hair); background: var(--surface-2);
  color: var(--ink); cursor: pointer; transition: border-color 0.15s ease, opacity 0.15s ease;
}
.bk-ring-leg-row:hover, .bk-ring-leg-row.is-active { border-color: var(--accent); }
.bk-ring-card.is-hovering .bk-ring-leg-row { opacity: 0.55; }
.bk-ring-card.is-hovering .bk-ring-leg-row.is-active { opacity: 1; }
.bk-ring-swatch { width: 10px; height: 10px; border-radius: 50%; display: block; }
.bk-ring-leg-row.tone-accent .bk-ring-swatch { background: var(--accent); }
.bk-ring-leg-row.tone-live .bk-ring-swatch { background: var(--live); }
.bk-ring-leg-row.tone-info .bk-ring-swatch { background: var(--info); }
.bk-ring-leg-copy { display: flex; flex-direction: column; min-width: 0; }
.bk-ring-leg-copy b { font-size: 12px; color: var(--ink); }
.bk-ring-leg-copy small { font-size: 10.5px; color: var(--ink3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.bk-ring-leg-num { font: 700 13px var(--mono); color: var(--ink); }

/* 4. Waterfall Chart */
.bk-wf-wrap { margin: 4px 0 12px; }
.bk-wf-svg { width: 100%; height: auto; display: block; }
.bk-wf-zero { stroke: var(--hair); stroke-width: 1; }
.bk-wf-conn { stroke: var(--ink3); stroke-width: 1; stroke-dasharray: 3 3; opacity: 0.6; }
.bk-wf-col { cursor: pointer; transition: opacity 0.15s ease; }
.bk-wf-col:hover { opacity: 0.88; }
.bk-wf-col.kind-gain .bk-wf-bar { fill: var(--ok); }
.bk-wf-col.kind-loss .bk-wf-bar { fill: var(--danger); }
.bk-wf-col.kind-total .bk-wf-bar { fill: var(--accent-fill); }
.bk-wf-val { fill: var(--ink); font: 700 11px var(--mono); }
.bk-wf-lbl { fill: var(--ink2); font: 600 10.5px var(--font-body); }

/* 5. Heatmap Chart */
.bk-heat-wrap { display: flex; flex-direction: column; gap: 8px; }
.bk-heat-legend {
  display: inline-flex; align-items: center; gap: 5px;
  font-size: 10.5px; align-self: flex-end;
}
.bk-heat-swatch {
  width: 14px; height: 14px; border-radius: 4px;
  border: 1px solid var(--hair); cursor: pointer; padding: 0;
  transition: transform 0.14s ease, border-color 0.14s ease;
}
.bk-heat-swatch:hover, .bk-heat-swatch.is-active { transform: scale(1.16); border-color: var(--ink); }
.bk-heat-table { width: 100%; border-collapse: separate; border-spacing: 3px; font-size: 11px; }
.bk-heat-row-lbl { font-weight: 600; color: var(--ink); white-space: nowrap; }
.bk-heat-td { text-align: center; padding: 1px; }
.bk-heat-cell {
  display: inline-flex; align-items: center; justify-content: center;
  min-width: 38px; height: 26px; padding: 0 6px; border-radius: 6px;
  font: 600 10.5px var(--mono); cursor: pointer;
  transition: opacity 0.15s ease, transform 0.15s ease;
}
.bk-heat-cell:hover { transform: translateY(-1px); }
.bk-heat-wrap.is-filtering .bk-heat-cell { opacity: 0.22; }
.bk-heat-wrap.is-filtering .bk-heat-cell.is-match { opacity: 1; box-shadow: inset 0 0 0 1.5px var(--ink); }
.bk-heat-cell.lvl-empty { background: transparent; color: var(--ink3); cursor: default; }
.bk-heat-cell.lvl-0, .bk-heat-swatch.lvl-0 { background: var(--surface-2); color: var(--ink3); }
.bk-heat-cell.lvl-1, .bk-heat-swatch.lvl-1 { background: var(--chart-scale-01); color: var(--ink); }
.bk-heat-cell.lvl-2, .bk-heat-swatch.lvl-2 { background: var(--chart-scale-02); color: var(--ink); }
.bk-heat-cell.lvl-3, .bk-heat-swatch.lvl-3 { background: var(--chart-scale-04); color: var(--accent-ink); }
.bk-heat-cell.lvl-4, .bk-heat-swatch.lvl-4 { background: var(--chart-scale-05); color: var(--accent-ink); }

/* 6. Live Line Chart */
.bk-live-wrap { margin-top: 8px; }
.bk-live-svg { width: 100%; height: auto; display: block; overflow: visible; }
.bk-stop-live-top { stop-color: var(--live); stop-opacity: 0.32; }
.bk-stop-live-bot { stop-color: var(--live); stop-opacity: 0.0; }
.bk-live-avg { stroke: var(--hair); stroke-dasharray: 4 4; stroke-width: 1; }
.bk-live-line { stroke: var(--live); stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; pointer-events: none; }
.bk-live-area { pointer-events: none; }
.bk-beacon-halo {
  fill: none; stroke: var(--live); stroke-width: 1.5; opacity: 0.65;
  animation: bk-beacon-pulse 1.8s ease-out infinite;
  transform-box: fill-box; transform-origin: center;
}
.bk-beacon-dot { fill: var(--live); stroke: var(--surface); stroke-width: 1.5; }
@keyframes bk-beacon-pulse {
  0% { transform: scale(0.7); opacity: 0.75; }
  100% { transform: scale(2.1); opacity: 0; }
}

/* 7A. Gauge Chart */
.bk-gauge-wrap { display: flex; justify-content: center; cursor: pointer; margin-top: 4px; }
.bk-gauge-svg { width: 100%; max-width: 210px; height: auto; display: block; }
.bk-gauge-tick { stroke: var(--hair); stroke-width: 1.2; stroke-linecap: round; }
.bk-gauge-track { stroke: var(--data-track); stroke-width: 12; stroke-linecap: round; }
.bk-gauge-fill { stroke: var(--accent); stroke-width: 12; stroke-linecap: round; transition: stroke-dashoffset 0.6s ease; }
.bk-gauge-tip { fill: var(--surface); stroke: var(--accent); stroke-width: 2.5; }
.bk-gauge-val { fill: var(--ink); font: 700 22px var(--mono); }
.bk-gauge-lbl { fill: var(--ink2); font: 600 10.5px var(--font-body); }
.bk-gauge-sub { fill: var(--ink3); font: 500 9.5px var(--mono); }

/* 7B. Sparkline */
.bk-spark { overflow: visible; }
.bk-stop-spark-top { stop-color: var(--chart-4); stop-opacity: 0.28; }
.bk-stop-spark-bot { stop-color: var(--chart-4); stop-opacity: 0.0; }
.bk-spark-line { stroke: var(--chart-4); stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; pointer-events: none; }
.bk-spark-area { pointer-events: none; }
.bk-spark-end { fill: var(--chart-4); stroke: var(--surface); stroke-width: 1.2; pointer-events: none; }

@media (max-width: 680px) {
  .bk-ring-card { grid-template-columns: 1fr; }
}
@media (prefers-reduced-motion: reduce) {
  .bk-beacon-halo { animation: none; opacity: 0.25; }
  .bk-ring-arc, .bk-funnel-stage, .bk-heat-cell { transition: none; }
}
`
