/**
 * Impact & ExCom dashboard layout, ExCom Presentation Mode, and boardroom print styles.
 * Loaded after SHELL_CSS and PAGES_SHARED_CSS in NAV_IDS order (operator/src/spa/manifest.ts).
 * Zero raw hex literals: every color references tokens defined in operator/src/spa/css.ts.
 */
export const IMPACT_CSS = `
.imp-shell { display: grid; gap: 14px; }
.imp-toolbar {
  display: flex; align-items: center; justify-content: space-between;
  gap: 10px; flex-wrap: wrap;
}
.imp-toolbar-left, .imp-toolbar-right {
  display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
}
.imp-seg {
  display: inline-flex; padding: 3px; gap: 2px;
  background: var(--surface-2); border: 1px solid var(--border);
  border-radius: var(--radius-control);
}
.imp-seg-btn {
  border: 0; background: transparent; color: var(--ink-2);
  padding: 5px 11px; border-radius: calc(var(--radius-control) - 3px);
  font: 600 12px var(--font-body); cursor: pointer;
  transition: background 140ms var(--ease-color), color 140ms var(--ease-color);
}
.imp-seg-btn:hover { color: var(--ink); }
.imp-seg-btn.on { background: var(--accent-fill); color: var(--accent-ink); }
.imp-export-btn {
  display: inline-flex; align-items: center; gap: 6px; text-decoration: none;
  padding: 6px 11px; border-radius: var(--radius-control);
  background: var(--surface); border: 1px solid var(--border);
  color: var(--ink); font: 600 12px var(--font-body); cursor: pointer;
}
.imp-export-btn:hover { border-color: var(--accent); color: var(--accent-text); }

.imp-hero-banner {
  position: relative; overflow: hidden;
  padding: 20px 22px 18px;
  background: var(--mantu-stage-bg);
  border: 1px solid var(--mantu-stage-border);
  color: var(--mantu-stage-ink);
  box-shadow: var(--shadow);
  print-color-adjust: exact; -webkit-print-color-adjust: exact;
}
.imp-hero-banner::before {
  content: ''; position: absolute; top: 0; left: 0; right: 0; height: 3px;
  background: var(--mantu-stripe); pointer-events: none;
}
.imp-hero-watermark-wrap {
  position: absolute; right: -22px; top: -28px; width: 220px; height: 220px;
  opacity: 0.11; pointer-events: none; z-index: 0;
}
.imp-hero-watermark { width: 100%; height: 100%; display: block; aspect-ratio: 1 / 1; }
.imp-banner-top, .imp-headline, .imp-subline, .imp-hero-ribbon { position: relative; z-index: 1; }
.imp-banner-top {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  flex-wrap: wrap; margin-bottom: 12px;
}
.imp-brand-lockup { display: inline-flex; align-items: center; gap: 9px; }
.imp-brand-tile {
  width: 28px; height: 28px; aspect-ratio: 1 / 1; border-radius: 8px; padding: 3px;
  background: var(--mantu-logo-bg); border: 1px solid var(--mantu-logo-border);
  display: grid; place-items: center; flex: none;
}
.imp-brand-eyebrow {
  font: 700 10.5px/1 var(--font-mono); letter-spacing: 0.12em; text-transform: uppercase;
  color: var(--mantu-stage-muted);
}
.imp-banner-meta { display: inline-flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.imp-privacy-badge {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 4px 11px; border-radius: var(--radius-pill);
  background: var(--mantu-pill-bg); border: 1px solid var(--mantu-pill-bg);
  color: var(--mantu-pill-ink); font: 700 11px var(--font-body);
  print-color-adjust: exact; -webkit-print-color-adjust: exact;
}
.imp-window-tag { font: 500 11px var(--font-mono); color: var(--mantu-stage-muted); }
.imp-headline {
  margin: 0 0 6px; font: 700 clamp(20px, 2.3vw, 27px)/1.2 var(--font-display);
  color: var(--mantu-stage-ink); letter-spacing: -0.025em; max-width: 820px;
}
.imp-subline { margin: 0; color: var(--mantu-stage-muted); font: 500 13px/1.5 var(--font-body); max-width: 780px; }
.imp-hero-ribbon {
  display: grid; grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px; margin-top: 16px; padding-top: 14px;
  border-top: 1px solid color-mix(in srgb, var(--mantu-stage-ink) 16%, transparent);
}
.imp-hero-stat {
  min-width: 0; padding: 10px 12px; border-radius: var(--radius-control);
  background: var(--mantu-stage-card);
  border: 1px solid color-mix(in srgb, var(--mantu-stage-ink) 14%, transparent);
  backdrop-filter: blur(8px);
}
.imp-hero-stat small {
  display: block; font: 600 10px/1.2 var(--font-mono); letter-spacing: 0.08em;
  text-transform: uppercase; color: var(--mantu-stage-muted);
}
.imp-hero-stat strong {
  display: block; margin-top: 4px;
  font: 700 clamp(18px, 1.8vw, 24px)/1.1 var(--font-display);
  font-variant-numeric: tabular-nums; color: var(--mantu-stage-ink);
}
.imp-hero-stat span {
  display: block; margin-top: 3px; font: 500 11px/1.3 var(--font-body);
  color: var(--mantu-stage-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.imp-hero-stat-accent {
  border-color: var(--mantu-stage-border);
  background: color-mix(in srgb, var(--mantu-yellow) 11%, transparent);
}
.imp-hero-stat-accent strong { color: var(--mantu-yellow); }

.imp-kpis {
  display: grid; grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}
.imp-kpis .kpi {
  min-width: 0; padding: 14px 14px 10px;
  transition: border-color 150ms var(--ease-color), transform 180ms var(--ease-spring);
}
.imp-kpis .kpi:hover { border-color: color-mix(in srgb, var(--accent) 42%, var(--border)); }
.imp-kpis .n { font-size: clamp(22px, 2.2vw, 30px); }
.imp-n-denom { font: 500 14px var(--font-body); color: var(--ink-3); }
.imp-kpi-value {
  border-color: color-mix(in srgb, var(--accent) 45%, var(--border-2));
  background: linear-gradient(160deg, var(--surface) 0%, var(--accent-soft) 100%);
}
.imp-kpi-value::before {
  content: ''; position: absolute; top: 0; left: 0; right: 0; height: 3px;
  background: var(--mantu-stripe); pointer-events: none;
}
.imp-roi-pill {
  display: inline-flex; align-items: center; padding: 3px 9px;
  border-radius: var(--radius-pill);
  background: var(--mantu-pill-bg); color: var(--mantu-pill-ink);
  font: 700 11px/1 var(--font-mono); letter-spacing: 0.02em;
  print-color-adjust: exact; -webkit-print-color-adjust: exact;
}
.imp-kpi-foot { margin-top: 8px; font: 500 11px var(--font-body); color: var(--ink-3); }
.imp-delta {
  display: inline-flex; align-items: center; padding: 2px 7px;
  border-radius: var(--radius-pill); font: 600 10px var(--font-mono);
}
.imp-delta.up { background: color-mix(in srgb, var(--ok) 14%, transparent); color: var(--ok); }
.imp-delta.down { background: color-mix(in srgb, var(--danger) 14%, transparent); color: var(--danger); }
.imp-delta.flat { background: var(--surface-2); color: var(--ink-3); }
.imp-meter-bar {
  margin-top: 10px; height: 8px; background: var(--data-track);
  border-radius: var(--radius-pill); overflow: hidden;
}
.imp-meter-fill { display: block; height: 8px; background: var(--accent-fill); border-radius: var(--radius-pill); }

.imp-pair {
  display: grid; grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px; align-items: start;
}
.imp-pair > .card { min-width: 0; }
.imp-card-head {
  display: flex; align-items: flex-start; justify-content: space-between;
  gap: 10px; flex-wrap: wrap; margin-bottom: 8px;
}
.imp-small-note { margin: 2px 0 10px; font-size: 12px; }
.imp-subhead { margin: 0 0 8px; font: 600 11px var(--font-body); color: var(--ink-2); text-transform: uppercase; letter-spacing: 0.04em; }
.imp-mt12 { margin-top: 14px; }

.imp-funnel-row { margin-bottom: 10px; }
.imp-funnel-meta {
  display: flex; align-items: baseline; justify-content: space-between; gap: 10px;
  margin-bottom: 4px;
}
.imp-funnel-title { display: flex; flex-direction: column; min-width: 0; }
.imp-funnel-title b { font-size: 13px; color: var(--ink); }
.imp-funnel-title span { font-size: 11px; }
.imp-funnel-nums { text-align: right; white-space: nowrap; }
.imp-funnel-nums strong { font: 700 15px var(--font-display); color: var(--ink); display: block; }
.imp-funnel-nums span { font-size: 11px; }
.imp-funnel-track {
  height: 12px; background: var(--data-track);
  border-radius: var(--radius-pill); overflow: hidden;
}
.imp-funnel-fill { display: block; height: 12px; border-radius: var(--radius-pill); }
.imp-funnel-fill.stage-0 { background: var(--chart-scale-02); }
.imp-funnel-fill.stage-1 { background: var(--chart-scale-03); }
.imp-funnel-fill.stage-2 { background: var(--chart-scale-04); }
.imp-funnel-fill.stage-3 { background: var(--accent-fill); }
.imp-funnel-fill.stage-4 { background: var(--ok); }
.imp-bottleneck {
  margin-top: 12px; padding: 9px 12px; border-radius: var(--radius-control);
  background: color-mix(in srgb, var(--warn) 12%, transparent);
  border: 1px solid color-mix(in srgb, var(--warn) 35%, transparent);
  color: var(--ink); font-size: 12px;
}
.imp-bottleneck.ok {
  background: color-mix(in srgb, var(--ok) 12%, transparent);
  border-color: color-mix(in srgb, var(--ok) 35%, transparent);
}

.imp-legend { display: inline-flex; gap: 12px; font-size: 11px; color: var(--ink-2); }
.imp-leg-bar, .imp-leg-line { display: inline-block; vertical-align: middle; margin-right: 5px; }
.imp-leg-bar { width: 10px; height: 10px; border-radius: 2px; background: var(--chart-scale-03); }
.imp-leg-line { width: 14px; height: 2px; background: var(--accent-fill); }
.imp-trend-svg { width: 100%; height: auto; display: block; }
.imp-axis { stroke: var(--border-2); stroke-width: 1; }
.imp-axis-mid { stroke: var(--border); stroke-width: 1; stroke-dasharray: 3 3; }
.imp-bar-msg { fill: var(--chart-scale-03); }
.imp-line-users { stroke: var(--accent-fill); stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.imp-trend-stats {
  display: flex; gap: 14px; flex-wrap: wrap; margin-top: 8px;
  padding-top: 8px; border-top: 1px solid var(--border);
  font-size: 12px; color: var(--ink-2);
}
.imp-trend-stats b { color: var(--ink); }

.imp-table-wrap { overflow-x: auto; }
.imp-map-wrap { margin: 4px 0 12px; }
.imp-map-wrap .corner-map-svg {
  width: 100%; height: auto; aspect-ratio: 520 / 300;
  border-radius: var(--radius-control); background: var(--map-ocean);
}
.imp-table-wrap table { width: 100%; border-collapse: collapse; font-size: 12px; }
.imp-table-wrap th {
  text-align: left; padding: 7px 8px; border-bottom: 1px solid var(--border-2);
  color: var(--ink-3); font: 600 10px var(--font-body); text-transform: uppercase; letter-spacing: 0.04em;
  white-space: nowrap;
}
.imp-table-wrap td {
  padding: 8px; border-bottom: 1px solid var(--border); color: var(--ink);
  vertical-align: middle;
}
.imp-table-wrap th.num, .imp-table-wrap td.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.imp-subcell { display: block; font-size: 10px; color: var(--ink-3); margin-top: 1px; }
.imp-ok-txt { color: var(--ok); font-weight: 600; }
.imp-bar-cell { position: relative; min-width: 72px; }
.imp-bar-cell span { position: relative; z-index: 1; font-weight: 600; }
.imp-inline-bar {
  position: absolute; right: 4px; top: 50%; transform: translateY(-50%);
  height: 18px; background: var(--accent-soft); border-radius: 4px; z-index: 0;
}

.imp-coh-table th:nth-child(n+3), .imp-coh-table td.imp-coh-cell { text-align: center; font-variant-numeric: tabular-nums; }
.imp-coh-cell { font: 600 11px var(--font-mono); border-radius: 4px; }
.imp-coh-cell.empty { color: var(--ink-3); background: transparent; }
.imp-coh-cell.c0 { color: var(--ink-3); background: var(--surface-2); }
.imp-coh-cell.c1 { color: var(--ink); background: var(--chart-scale-01); }
.imp-coh-cell.c2 { color: var(--ink); background: var(--chart-scale-02); }
.imp-coh-cell.c3 { color: var(--accent-ink); background: var(--chart-scale-04); }
.imp-coh-cell.c4 { color: var(--accent-ink); background: var(--accent-fill); }

.imp-depth-grid { display: grid; gap: 12px; }
.imp-mix-row {
  display: grid; grid-template-columns: 96px minmax(0, 1fr) 86px;
  gap: 8px; align-items: center; margin-bottom: 6px; font-size: 12px;
}
.imp-mix-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ink); font-weight: 500; }
.imp-mix-track { height: 10px; background: var(--data-track); border-radius: var(--radius-pill); overflow: hidden; }
.imp-mix-fill { display: block; height: 10px; background: var(--accent-fill); border-radius: var(--radius-pill); }
.imp-mix-val { text-align: right; font-variant-numeric: tabular-nums; color: var(--ink-2); font-size: 11px; }
.imp-chip-list { display: flex; flex-wrap: wrap; gap: 6px; }
.imp-q-chip {
  display: inline-flex; gap: 5px; padding: 4px 9px;
  background: var(--surface-2); border: 1px solid var(--border);
  border-radius: var(--radius-pill); font-size: 11px; color: var(--ink-2);
}
.imp-q-chip b { color: var(--ink); }
.imp-qual-strip {
  display: grid; grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.imp-qual-strip > div {
  padding: 8px 10px; background: var(--surface-2); border: 1px solid var(--border);
  border-radius: var(--radius-control);
}
.imp-qual-strip small { display: block; font-size: 10px; color: var(--ink-3); text-transform: uppercase; }
.imp-qual-strip b { font: 700 14px var(--font-display); color: var(--ink); }

.imp-ledger { display: grid; gap: 8px; }
.imp-ledger-row {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 9px 10px; border: 1px solid var(--border); border-radius: var(--radius-control);
  background: var(--surface-2);
}
.imp-ledger-row.total {
  background: var(--accent-soft); border-color: var(--border-2);
}
.imp-ledger-val { text-align: right; white-space: nowrap; }
.imp-ledger-val b { font: 700 15px var(--font-display); color: var(--ink); }

.imp-assumptions { margin-top: 10px; font-size: 12px; }
.imp-assumptions summary { cursor: pointer; color: var(--accent-text); font-weight: 600; padding: 4px 0; }
.imp-assumptions-form {
  display: grid; grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px; margin-top: 8px; padding: 10px;
  background: var(--surface-2); border: 1px solid var(--border); border-radius: var(--radius-control);
}
.imp-assumptions-form label { display: grid; gap: 4px; font-size: 11px; color: var(--ink-2); }
.imp-assumptions-form input, .imp-assumptions-form select {
  padding: 6px 8px; border-radius: var(--radius-control);
  border: 1px solid var(--border-2); background: var(--surface); color: var(--ink); font-size: 12px;
}
.imp-assumptions-form button { grid-column: 1 / -1; justify-self: start; }

.imp-roster-controls { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.imp-roster-search { min-width: 210px; margin: 0; }
.imp-sort-select {
  padding: 6px 10px; border-radius: var(--radius-control);
  border: 1px solid var(--border-2); background: var(--surface); color: var(--ink); font-size: 12px;
}
.imp-cohort-pills { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 12px; }
.imp-pill-btn {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 5px 10px; border-radius: var(--radius-pill);
  border: 1px solid var(--border); background: var(--surface-2);
  color: var(--ink-2); font: 600 11px var(--font-body); cursor: pointer;
}
.imp-pill-btn span { font-family: var(--font-mono); opacity: 0.85; }
.imp-pill-btn.on { background: var(--accent-fill); border-color: var(--accent-fill); color: var(--accent-ink); }

.imp-stage {
  display: inline-flex; padding: 2px 8px; border-radius: var(--radius-pill);
  font: 600 10px var(--font-body); white-space: nowrap;
}
.imp-stage.champion { background: color-mix(in srgb, var(--ok) 16%, transparent); color: var(--ok); }
.imp-stage.habitual { background: var(--accent-soft); color: var(--accent-text); }
.imp-stage.activated { background: color-mix(in srgb, var(--info) 16%, transparent); color: var(--info); }
.imp-stage.installed { background: var(--surface-2); color: var(--ink-2); }
.imp-stage.dormant { background: color-mix(in srgb, var(--danger) 15%, transparent); color: var(--danger); }
.imp-stage.invited { background: color-mix(in srgb, var(--warn) 16%, transparent); color: var(--warn); }
.imp-action-cell { min-width: 190px; color: var(--ink-2); font-size: 11px; }

/* ExCom Presentation Mode: clean full-width boardroom layout (collapses 288px rail column) */
body.excom-present .shell { grid-template-columns: 1fr; }
body.excom-present .rail,
body.excom-present .mobile-bar { display: none; }
body.excom-present .main { width: 100%; max-width: 1380px; margin-inline: auto; padding: 24px 28px; }

@media (max-width: 1040px) {
  .imp-hero-ribbon { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .imp-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .imp-pair { grid-template-columns: 1fr; }
}
@media (max-width: 640px) {
  .imp-hero-ribbon { grid-template-columns: 1fr; }
  .imp-kpis { grid-template-columns: 1fr; }
  .imp-assumptions-form { grid-template-columns: 1fr; }
}

@media print {
  .rail, .mobile-bar, .imp-toolbar, .imp-assumptions, .imp-roster-controls, .imp-cohort-pills, .toast-region {
    display: none !important;
  }
  .main { margin-left: 0 !important; padding: 0 !important; }
  .card { break-inside: avoid; box-shadow: none !important; }
  .imp-pair { grid-template-columns: 1fr 1fr; }
  .imp-kpis { grid-template-columns: repeat(3, 1fr); }
}
`
