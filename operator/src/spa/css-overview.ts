/** Overview-only layout. Loaded after the shared card and volume rules. */
export const OVERVIEW_CSS = `
[data-overview-kpis] {
  grid-template-columns: repeat(6, minmax(0, 1fr));
}
[data-overview-kpis] > .kpi { grid-column: span 2; }
[data-overview-kpis] .n { overflow-wrap: anywhere; font-size: clamp(22px, 2.4vw, 32px); }
.ov-updated-pill {
  display: inline-flex; align-items: center; padding: 4px 10px;
  border-radius: var(--radius-pill); background: var(--surface-2);
  border: 1px solid var(--border); color: var(--ink-2);
  font: 600 11px var(--font-mono);
}
.ov-inline-link { color: var(--accent-text); font-weight: 600; text-decoration: underline; }
.ov-checklist { padding: 13px 16px; }
.ov-checklist[hidden] { display: none !important; }
.ov-checklist-head {
  display: flex; align-items: center; justify-content: space-between;
  gap: 10px; margin-bottom: 10px;
}
.ov-checklist-dismiss { padding: 4px 10px; font-size: 11px; }
.ov-checklist-steps {
  display: grid; grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 8px; margin: 0; padding: 0; list-style: none;
}
.ov-check-item {
  display: flex; align-items: center; gap: 7px; padding: 8px 10px;
  border-radius: var(--radius-control); background: var(--surface-2);
  border: 1px solid var(--border); font-size: 11.5px;
}
.ov-check-item a { color: var(--ink); font-weight: 600; text-decoration: none; }
.ov-check-item a:hover { color: var(--accent-text); text-decoration: underline; }
.ov-check-item.is-done { opacity: 0.72; border-color: color-mix(in srgb, var(--ok) 40%, var(--border)); }
.ov-check-item.is-done a { text-decoration: line-through; color: var(--ink-2); }
.ov-check-dot {
  width: 16px; height: 16px; border-radius: 999px; flex: none;
  display: inline-flex; align-items: center; justify-content: center;
  border: 1px solid var(--border-2); font: 700 10px var(--font-mono); color: var(--ok);
}
.ov-check-item.is-done .ov-check-dot {
  background: color-mix(in srgb, var(--ok) 18%, transparent); border-color: var(--ok);
}
.ov-pair {
  display: grid; grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px; align-items: start;
}
.ov-pair > .card { min-width: 0; }
.geo-map-card { padding-bottom: 12px; }
.geo-map-head {
  display: flex; align-items: center; justify-content: space-between;
  gap: 8px; flex-wrap: wrap;
}
.geo-map-head .eyebrow { margin: 0; }
.geo-map-actions { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.geo-map-meta { color: var(--ink2); font: 500 11px var(--mono); }
.geo-map-reset { padding: 3px 8px; font-size: 11px; }
.geo-map-reset[hidden] { display: none; }
.geo-map-hint { margin-top: 6px; font-size: 11px; }
.geo-map-card .corner-map-svg {
  width: 100%; height: auto; aspect-ratio: 520 / 300;
  margin: 8px 0 0; border-radius: var(--radius-control);
  background: var(--map-ocean);
}
.corner-map-svg path[data-iso].is-active { cursor: pointer; transition: opacity 0.14s ease; }
.corner-map-svg path[data-iso].is-active:hover { opacity: 0.85; }
.corner-map-svg path[data-iso].is-selected { stroke: var(--ink); stroke-width: 1.4px; }
.corner-user-pin { cursor: pointer; }
.corner-user-halo {
  fill: color-mix(in srgb, var(--live) 28%, transparent);
  stroke: var(--live); stroke-width: 1px;
}
.corner-user-dot {
  fill: var(--live); stroke: var(--surface); stroke-width: 1.4px;
}
.ov-impact-strip {
  position: relative; overflow: hidden;
  display: flex; align-items: center; justify-content: space-between;
  gap: 14px; flex-wrap: wrap; padding: 15px 18px;
  background: var(--mantu-stage-bg);
  border: 1px solid var(--mantu-stage-border);
  color: var(--mantu-stage-ink);
}
.ov-impact-strip::before {
  content: ''; position: absolute; top: 0; left: 0; right: 0; height: 3px;
  background: var(--mantu-stripe); pointer-events: none;
}
.ov-impact-lead { display: flex; align-items: center; gap: 12px; min-width: 0; }
.ov-impact-brand {
  width: 32px; height: 32px; aspect-ratio: 1 / 1; border-radius: 9px; padding: 3px;
  background: var(--mantu-logo-bg); border: 1px solid var(--mantu-logo-border);
  display: grid; place-items: center; flex: none;
}
.ov-impact-strip .eyebrow { margin: 0 0 3px; color: var(--mantu-yellow); letter-spacing: 0.1em; }
.ov-impact-strip .sub { color: var(--mantu-stage-muted); font-size: 12.5px; }
.ov-impact-cta {
  display: inline-flex; align-items: center; text-decoration: none;
  padding: 9px 16px; border-radius: var(--radius-pill);
  background: var(--mantu-pill-bg); color: var(--mantu-pill-ink);
  font: 700 12px/1 var(--font-body); white-space: nowrap;
  box-shadow: 0 4px 14px -4px color-mix(in srgb, var(--mantu-yellow) 45%, transparent);
  transition: transform 150ms var(--ease-spring), filter 150ms var(--ease-color);
}
.ov-impact-cta:hover { filter: brightness(1.05); transform: translateY(-1px); }
.works-path {
  display: grid; grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px; margin: 8px 0 16px; padding: 0; list-style: none;
  counter-reset: setup-step;
}
.works-path > li {
  min-width: 0; padding: 12px; border: 1px solid var(--hair);
  border-radius: var(--radius-control); background: var(--surface-2);
  counter-increment: setup-step;
}
.works-path > li::before {
  content: counter(setup-step, decimal-leading-zero);
  display: inline-block; margin-bottom: 8px;
  color: var(--accent-text); font: 600 11px var(--mono);
}
.works-path b, .works-path span, .works-path small { display: block; }
.works-path b { color: var(--ink); font-size: 13px; }
.works-path span, .works-path small { margin-top: 4px; color: var(--ink2); font-size: 11px; }
.works-path small { color: var(--ink3); }
.overview-events-link { margin-top: 10px; }
.vol-head {
  display: grid; grid-template-columns: minmax(0, 1fr) 56px 64px;
  gap: 8px; padding: 2px 8px 5px;
  color: var(--ink3); font: 600 10px var(--font-body);
}
.vol-head > :nth-child(n+2) { text-align: right; }
.vol-row { grid-template-columns: minmax(0, 1fr) 56px 64px; }
.vol-row > .vol-bar { position: absolute; }
.vol-row > span:first-of-type {
  min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.vol-row > span:nth-of-type(n+2) { text-align: right; }
[data-overview-people] { overflow-x: auto; }
[data-overview-people] .people-row {
  min-width: 720px; display: grid;
  grid-template-columns: 56px minmax(130px, 1.3fr) minmax(150px, 1.5fr) 100px 90px 80px;
  gap: 12px; align-items: center; padding: 8px 0;
  border-top: 1px solid var(--hair); font-size: 12px;
}
[data-overview-people] .people-row > * { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
@media (max-width: 760px) {
  [data-overview-kpis] { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  [data-overview-kpis] > .kpi:nth-child(n) { grid-column: auto; }
  .ov-checklist-steps { grid-template-columns: 1fr; }
  .ov-pair { grid-template-columns: 1fr; }
  .works-path { grid-template-columns: 1fr; }
}
@media (max-width: 560px) {
  [data-overview-kpis] { grid-template-columns: 1fr; }
}
`
