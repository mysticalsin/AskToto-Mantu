/**
 * Impact & ExCom dashboard layout, 3-tab Executive Brief, Cross-Filter Chips,
 * License Waste Reclamation, ExCom Presentation Mode, and boardroom print styles.
 * Loaded after SHELL_CSS and PAGES_SHARED_CSS in NAV_IDS order (operator/src/spa/manifest.ts).
 * Zero raw hex literals: every color references tokens defined in operator/src/spa/css.ts.
 */
export const IMPACT_CSS = `
.imp-shell { display: grid; gap: 14px; position: relative; }
.imp-pane { display: grid; gap: 14px; }
.imp-pane[hidden] { display: none !important; }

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
.imp-board-pack-btn {
  background: var(--accent-fill); border-color: var(--accent-fill); color: var(--accent-ink);
}
.imp-board-pack-btn:hover { filter: brightness(1.06); color: var(--accent-ink); }

.imp-viewer-pill, .imp-viewer-badge {
  display: inline-flex; align-items: center; padding: 4px 10px;
  border-radius: var(--radius-pill);
  background: var(--accent-soft); border: 1px solid var(--accent);
  color: var(--accent-text); font: 700 11px var(--font-body);
}

/* 3-tab Executive Brief navigation bar */
.imp-tabs {
  display: inline-flex; gap: 4px; padding: 4px; width: fit-content; max-width: 100%;
  overflow-x: auto; background: var(--surface-2); border: 1px solid var(--border);
  border-radius: var(--radius-control);
}
.imp-tab-btn {
  border: 0; background: transparent; color: var(--ink-2);
  padding: 7px 14px; border-radius: calc(var(--radius-control) - 3px);
  font: 600 12.5px var(--font-body); cursor: pointer; white-space: nowrap;
  transition: background 140ms var(--ease-color), color 140ms var(--ease-color);
}
.imp-tab-btn:hover { color: var(--ink); }
.imp-tab-btn.on {
  background: var(--surface); color: var(--ink); box-shadow: var(--shadow);
}

/* Active Cross-Filter Chips Bar */
.imp-filter-bar {
  display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
  padding: 8px 12px; border-radius: var(--radius-control);
  background: var(--accent-soft); border: 1px solid color-mix(in srgb, var(--accent) 40%, var(--border));
}
.imp-filter-bar[hidden] { display: none !important; }
.imp-filter-chip {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 4px 10px; border-radius: var(--radius-pill);
  background: var(--surface); border: 1px solid var(--border-2);
  color: var(--ink); font: 600 11.5px var(--font-body); cursor: pointer;
}
.imp-filter-chip:hover { border-color: var(--accent); color: var(--accent-text); }
.imp-filter-clear {
  margin-left: auto; border: 0; background: transparent;
  color: var(--accent-text); font: 600 11.5px var(--font-body); cursor: pointer;
}

/* Inline Funnel Stage Filter Summary Banner (works in ExCom & Viewer mode) */
.imp-stage-banner {
  display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
  padding: 10px 14px; border-radius: var(--radius-control);
  background: var(--surface-2);
  border: 1px solid color-mix(in srgb, var(--accent) 45%, var(--border));
  border-left: 3px solid var(--accent);
}
.imp-stage-banner[hidden] { display: none !important; }
.imp-stage-banner-main { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; min-width: 0; }
.imp-stage-banner-pill {
  display: inline-flex; align-items: center; padding: 3px 9px;
  border-radius: var(--radius-pill);
  background: var(--accent-fill); color: var(--accent-ink);
  font: 700 11px var(--font-body); white-space: nowrap;
}
.imp-stage-banner-copy { display: flex; flex-direction: column; gap: 2px; min-width: 0; font-size: 12px; color: var(--ink); }
.imp-stage-banner-copy strong { font: 700 12.5px var(--font-body); color: var(--ink); }
.imp-stage-banner-copy small { font-size: 11.5px; color: var(--ink-2); }
.imp-stage-banner-meta { display: inline-flex; align-items: center; gap: 10px; font-size: 11.5px; color: var(--ink-2); }
.imp-stage-bu-badge {
  display: inline-flex; align-items: center; margin-top: 3px;
  padding: 2px 7px; border-radius: var(--radius-pill);
  background: var(--accent-soft); color: var(--accent-text);
  font: 600 10px var(--font-mono); white-space: nowrap;
}
.imp-stage-bu-badge[hidden] { display: none !important; }
.imp-clickable-row.is-stage-match {
  background: color-mix(in srgb, var(--accent-soft) 55%, transparent);
}

/* Floating Exit ExCom Mode pill */
.imp-exit-excom {
  display: none; position: fixed; top: 14px; right: 18px; z-index: 80;
  padding: 7px 14px; border-radius: var(--radius-pill);
  background: var(--mantu-stage-bg); color: var(--mantu-stage-ink);
  border: 1px solid var(--mantu-stage-border); box-shadow: var(--shadow);
  font: 700 12px var(--font-body); cursor: pointer;
}
.imp-exit-excom:hover { filter: brightness(1.08); }
body.excom-present .imp-exit-excom { display: inline-flex; align-items: center; gap: 6px; }

/* Narrative Banner Card */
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
.imp-banner-top, .imp-headline, .imp-subline, .imp-narrative-grid { position: relative; z-index: 1; }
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
  margin: 0 0 6px; font: 700 clamp(20px, 2.2vw, 26px)/1.22 var(--font-display);
  color: var(--mantu-stage-ink); letter-spacing: -0.025em; max-width: 900px;
}
.imp-subline { margin: 0; color: var(--mantu-stage-muted); font: 500 13px/1.5 var(--font-body); max-width: 820px; }

.imp-narrative-grid {
  display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr);
  gap: 14px; margin-top: 16px; padding-top: 14px;
  border-top: 1px solid color-mix(in srgb, var(--mantu-stage-ink) 16%, transparent);
}
.imp-narrative-col {
  min-width: 0; padding: 12px 14px; border-radius: var(--radius-control);
  background: var(--mantu-stage-card);
  border: 1px solid color-mix(in srgb, var(--mantu-stage-ink) 14%, transparent);
}
.imp-narrative-label {
  margin: 0 0 8px; font: 700 10.5px var(--font-mono); letter-spacing: 0.08em;
  text-transform: uppercase; color: var(--mantu-yellow);
}
.imp-narrative-list {
  margin: 0; padding-left: 16px; display: grid; gap: 6px;
  font: 500 12.5px/1.45 var(--font-body); color: var(--mantu-stage-ink);
}
.imp-act-list { display: grid; gap: 7px; }
.imp-act-item {
  display: grid; grid-template-columns: auto minmax(0, 1fr) auto;
  gap: 8px; align-items: center; text-align: left; width: 100%;
  padding: 7px 9px; border-radius: var(--radius-control);
  background: color-mix(in srgb, var(--mantu-stage-ink) 7%, transparent);
  border: 1px solid color-mix(in srgb, var(--mantu-stage-ink) 14%, transparent);
  color: var(--mantu-stage-ink); font: 500 12px/1.35 var(--font-body);
}
.imp-act-item.is-clickable { cursor: pointer; transition: border-color 140ms ease, background 140ms ease; }
.imp-act-item.is-clickable:hover { border-color: var(--mantu-yellow); background: color-mix(in srgb, var(--mantu-yellow) 12%, transparent); }
.imp-act-copy { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.imp-act-copy strong { font-size: 12px; color: var(--mantu-stage-ink); }
.imp-act-copy small { font-size: 11px; color: var(--mantu-stage-muted); }
.imp-act-cta {
  padding: 3px 8px; border-radius: var(--radius-pill);
  background: var(--mantu-pill-bg); color: var(--mantu-pill-ink);
  font: 700 10px var(--font-body); white-space: nowrap;
}
.imp-sev {
  display: inline-flex; padding: 2px 7px; border-radius: var(--radius-pill);
  font: 700 9.5px var(--font-mono); text-transform: uppercase;
}
.imp-sev.sev-high { background: color-mix(in srgb, var(--danger) 28%, transparent); color: var(--mantu-stage-ink); }
.imp-sev.sev-medium { background: color-mix(in srgb, var(--warn) 28%, transparent); color: var(--mantu-stage-ink); }
.imp-sev.sev-low { background: color-mix(in srgb, var(--ok) 26%, transparent); color: var(--mantu-stage-ink); }

/* 4 Non-Duplicated Hero KPIs */
.imp-kpis {
  display: grid; grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}
.imp-kpis .kpi {
  min-width: 0; padding: 14px 14px 10px; position: relative;
  transition: border-color 150ms var(--ease-color), transform 180ms var(--ease-spring);
}
.imp-kpis .kpi:hover { border-color: color-mix(in srgb, var(--accent) 42%, var(--border)); }
.imp-kpis .n { font-size: clamp(22px, 2.1vw, 30px); }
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
.imp-inline-link { color: var(--accent-text); font-weight: 600; text-decoration: underline; }
.imp-delta {
  display: inline-flex; align-items: center; padding: 2px 7px;
  border-radius: var(--radius-pill); font: 600 10px var(--font-mono);
}
.imp-delta.up { background: color-mix(in srgb, var(--ok) 14%, transparent); color: var(--ok); }
.imp-delta.down { background: color-mix(in srgb, var(--danger) 14%, transparent); color: var(--danger); }
.imp-delta.flat { background: var(--surface-2); color: var(--ink-3); }

/* Rollout Targets Progress Bar */
.imp-targets-card { padding: 13px 16px; }
.imp-targets-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
.imp-target-item { display: grid; gap: 6px; }
.imp-target-meta { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; font-size: 12px; color: var(--ink-2); }
.imp-target-meta strong { font: 700 13px var(--font-mono); color: var(--ink); }
.imp-target-track { height: 10px; background: var(--data-track); border-radius: var(--radius-pill); overflow: hidden; }
.imp-target-fill { display: block; height: 10px; border-radius: var(--radius-pill); }
.imp-target-fill.fill-adoption { background: var(--accent-fill); }
.imp-target-fill.fill-habitual { background: var(--live); }

/* License Waste & Reclamation Card */
.imp-waste-card { padding: 16px; }
.imp-waste-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.imp-waste-stats {
  display: grid; grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px; margin: 10px 0 12px;
}
.imp-waste-stat {
  padding: 10px 12px; border-radius: var(--radius-control);
  background: var(--surface-2); border: 1px solid var(--border);
}
.imp-waste-stat small { display: block; font-size: 10.5px; color: var(--ink-3); text-transform: uppercase; }
.imp-waste-stat strong { display: block; margin-top: 4px; font: 700 18px var(--font-display); color: var(--ink); }
.imp-waste-groups { display: flex; flex-wrap: wrap; gap: 6px; }
.imp-reclaim-panel {
  margin-top: 12px; padding: 12px; border-radius: var(--radius-control);
  background: var(--surface-2); border: 1px solid color-mix(in srgb, var(--danger) 40%, var(--border));
}
.imp-reclaim-panel[hidden] { display: none !important; }
.imp-reclaim-actions { display: flex; gap: 8px; margin-top: 10px; flex-wrap: wrap; }

/* AI Unit Economics: Data Coverage & 3 Fixed Gauges */
.imp-coverage-banner {
  display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
  padding: 12px 16px;
}
.imp-coverage-banner.is-truncated { border-left: 3px solid var(--warn); }
.imp-coverage-copy { display: flex; flex-direction: column; gap: 2px; font-size: 12px; }
.imp-trunc-badge {
  display: inline-flex; padding: 3px 10px; border-radius: var(--radius-pill);
  background: color-mix(in srgb, var(--warn) 18%, transparent); color: var(--warn);
  font: 700 11px var(--font-mono);
}
.imp-gauges-3 {
  display: grid; grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px; align-items: center;
}
.imp-gauge-card {
  padding: 8px; border-radius: var(--radius-control);
  background: var(--surface-2); border: 1px solid var(--border);
}
.imp-spend-hero { display: flex; flex-direction: column; gap: 4px; margin: 6px 0 10px; }
.imp-spend-hero strong { font: 700 26px var(--font-display); color: var(--ink); }

/* Pairs, Legends, Tables */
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

.imp-bottleneck {
  margin-top: 12px; padding: 9px 12px; border-radius: var(--radius-control);
  background: color-mix(in srgb, var(--warn) 12%, transparent);
  border: 1px solid color-mix(in srgb, var(--warn) 35%, transparent);
  color: var(--ink); font-size: 12px;
}

.imp-legend { display: inline-flex; gap: 12px; font-size: 11px; color: var(--ink-2); }
.imp-leg-bar, .imp-leg-line { display: inline-block; vertical-align: middle; margin-right: 5px; }
.imp-leg-bar { width: 10px; height: 10px; border-radius: 2px; background: var(--accent); }
.imp-leg-line { width: 14px; height: 2px; background: var(--live); }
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
.imp-sort-th {
  border: 0; background: transparent; padding: 0; color: inherit; font: inherit;
  text-transform: inherit; letter-spacing: inherit; cursor: pointer;
}
.imp-sort-th:hover, .imp-sort-th.is-sorted { color: var(--accent-text); }
.imp-clickable-row { cursor: pointer; transition: background 120ms ease; }
.imp-clickable-row:hover { background: var(--surface-2); }
.imp-clickable-row.is-selected { background: var(--accent-soft); }
.imp-subcell { display: block; font-size: 10px; color: var(--ink-3); margin-top: 1px; }
.imp-ok-txt { color: var(--ok); font-weight: 600; }
.imp-warn-num { color: var(--warn); font-weight: 700; }

/* BU RAG Status Pills */
.imp-rag {
  display: inline-flex; padding: 2px 8px; border-radius: var(--radius-pill);
  font: 700 10px var(--font-mono); white-space: nowrap;
}
.imp-rag.rag-green { background: color-mix(in srgb, var(--ok) 16%, transparent); color: var(--ok); }
.imp-rag.rag-amber { background: color-mix(in srgb, var(--warn) 18%, transparent); color: var(--warn); }
.imp-rag.rag-red { background: color-mix(in srgb, var(--danger) 16%, transparent); color: var(--danger); }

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
.imp-q-chip.is-clickable { cursor: pointer; }
.imp-q-chip.is-clickable:hover { border-color: var(--accent); color: var(--accent-text); }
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
.imp-assumptions-actions { grid-column: 1 / -1; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }

.imp-roster-controls { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.imp-print-opt { display: inline-flex; align-items: center; gap: 5px; font-size: 11.5px; color: var(--ink-2); cursor: pointer; }
.imp-roster-search { min-width: 200px; margin: 0; }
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

/* Boardroom print header (hidden on screen, shown in print) */
.imp-print-header { display: none; }

/* ExCom Presentation Mode: clean full-width boardroom layout (collapses 288px rail column) */
body.excom-present .shell { grid-template-columns: 1fr; }
body.excom-present .rail,
body.excom-present .mobile-bar { display: none; }
body.excom-present .main { width: 100%; max-width: 1380px; margin-inline: auto; padding: 24px 28px; }

@media (max-width: 1100px) {
  .imp-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .imp-narrative-grid, .imp-pair, .imp-targets-grid { grid-template-columns: 1fr; }
  .imp-gauges-3 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 640px) {
  .imp-kpis, .imp-waste-stats, .imp-gauges-3, .imp-assumptions-form { grid-template-columns: 1fr; }
}

@media print {
  @page { size: landscape; margin: 10mm; }
  .rail, .mobile-bar, .imp-toolbar, .imp-tabs, .imp-filter-bar, .imp-stage-banner, .imp-assumptions,
  .imp-roster-controls, .imp-cohort-pills, .imp-reclaim-panel, .imp-waste-actions,
  .imp-exit-excom, .toast-region {
    display: none !important;
  }
  .imp-pane, .imp-pane[hidden] { display: block !important; }
  .imp-pane > * + * { margin-top: 12px; }
  .imp-pane + .imp-pane { break-before: page; page-break-before: always; }
  .imp-print-header {
    display: flex !important; align-items: center; justify-content: space-between;
    padding-bottom: 8px; margin-bottom: 10px; border-bottom: 1px solid var(--border-2);
    font: 600 11px var(--font-body); color: var(--ink);
  }
  .imp-print-brand { display: inline-flex; align-items: center; gap: 8px; }
  .imp-print-brand svg { width: 20px; height: 20px; }
  .imp-roster-card { display: none !important; }
  body.imp-print-roster .imp-roster-card { display: block !important; }
  .main { margin-left: 0 !important; padding: 0 !important; max-width: none !important; }
  .card { break-inside: avoid; box-shadow: none !important; }
  .imp-pair { grid-template-columns: 1fr 1fr; }
  .imp-kpis { grid-template-columns: repeat(4, 1fr); }
}
`
