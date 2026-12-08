/**
 * Shared page-body utility classes (plan P0.4). Every page module under operator/src/render/
 * pages/ used to carry its spacing as inline `style="padding-bottom:10px"` etc.; gates.mjs gate
 * 2 requires zero inline `style=` in the rendered preview HTML, so those became classes here.
 * No page currently needs a style unique to only that page beyond these shared utilities, so
 * there is one shared file rather than eleven near-identical `css-<page>.ts` files; a page that
 * later needs something page-specific gets its own `css-<page>.ts` at that point.
 *
 * Also carries `display: block` for the percentage bars operator/src/render/pages/_shared.ts's
 * `percentBar()` renders as a sized `<svg>` (an XML `width`/`height` attribute, not `style=`) in
 * place of the old `<span style="width:...%">` -- the class itself (`.vol-bar`, `.geo-bar`,
 * `.crm-funnel-ok`, `.crm-funnel-fail`) keeps its existing background/position rules in
 * operator/src/spa/css.ts (design-lead's file) unchanged; this only adds the one property an
 * SVG needs that a span did not.
 */
export const PAGES_SHARED_CSS = `
.pad-b10 { padding-bottom: 10px; }
.pad-b8 { padding-bottom: 8px; }
.pad-b6 { padding-bottom: 6px; }
.mg-b8 { margin-bottom: 8px; }
.mg-0 { margin: 0; }
.mg-t14 { margin-top: 14px; }
.pad-8-0 { padding: 8px 0; }
svg.vol-bar, svg.geo-bar, svg.crm-funnel-ok, svg.crm-funnel-fail { display: block; }
svg.geo-bar { top: 50%; bottom: auto; height: 22px; transform: translateY(-50%); }
[data-geo-table] td:first-child { position: relative; isolation: isolate; padding-left: 6px; }
.geo-label { position: relative; z-index: 1; }

/* Plain-English (?) definition popovers (hover + focus + click/tap) */
.info-pop-wrap { position: relative; display: inline-flex; align-items: center; margin-left: 5px; vertical-align: middle; }
.info-pop-btn {
  display: inline-flex; align-items: center; justify-content: center;
  width: 15px; height: 15px; padding: 0; border-radius: 999px;
  border: 1px solid var(--border-2); background: var(--surface-2);
  color: var(--ink-3); font: 700 9.5px/1 var(--font-mono); cursor: pointer;
  transition: border-color 140ms var(--ease-color), color 140ms var(--ease-color);
}
.info-pop-btn:hover, .info-pop-btn:focus-visible, .info-pop-wrap.is-open .info-pop-btn {
  border-color: var(--accent); color: var(--accent-text); outline: none;
}
.info-pop-card {
  position: absolute; left: 50%; bottom: calc(100% + 7px); transform: translateX(-50%);
  width: max-content; max-width: 240px; padding: 8px 10px; border-radius: 10px;
  background: var(--mantu-tip-bg); color: var(--mantu-tip-ink);
  border: 1px solid var(--mantu-tip-border); box-shadow: var(--shadow);
  font: 500 11.5px/1.4 var(--font-body); text-transform: none; letter-spacing: 0;
  white-space: normal; text-align: left; z-index: 90;
  opacity: 0; visibility: hidden; pointer-events: none;
  transition: opacity 120ms ease, visibility 120ms ease;
}
.info-pop-wrap:hover .info-pop-card,
.info-pop-wrap:focus-within .info-pop-card,
.info-pop-wrap.is-open .info-pop-card { opacity: 1; visibility: visible; pointer-events: auto; }

/* Proactive "Needs Attention" anomaly strip (E10) */
.anom-strip {
  padding: 12px 14px; border-left: 3px solid var(--warn);
  background: linear-gradient(90deg, color-mix(in srgb, var(--warn) 8%, var(--surface)) 0%, var(--surface) 60%);
}
.anom-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
.anom-count { font: 600 11px var(--font-mono); color: var(--ink-2); }
.anom-list { display: grid; gap: 7px; }
.anom-row {
  display: grid; grid-template-columns: auto minmax(0, 1fr) auto;
  gap: 10px; align-items: center; padding: 8px 10px;
  border-radius: var(--radius-control); background: var(--surface-2);
  border: 1px solid var(--border);
}
.anom-sev {
  display: inline-flex; align-items: center; padding: 2px 8px;
  border-radius: var(--radius-pill); font: 700 10px var(--font-mono); text-transform: uppercase;
}
.anom-sev.sev-critical { background: color-mix(in srgb, var(--danger) 16%, transparent); color: var(--danger); }
.anom-sev.sev-warning { background: color-mix(in srgb, var(--warn) 18%, transparent); color: var(--warn); }
.anom-sev.sev-info { background: color-mix(in srgb, var(--info) 16%, transparent); color: var(--info); }
.anom-copy { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.anom-copy strong { font-size: 12.5px; color: var(--ink); }
.anom-copy span { font-size: 11.5px; color: var(--ink-2); }
.anom-jump { text-decoration: none; white-space: nowrap; font-size: 11.5px; padding: 5px 10px; }

/* Page export action group */
.export-actions { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.export-actions a.tool { text-decoration: none; }

/* Density & reduced motion preferences applied via html attributes */
html[data-density="compact"] .card { padding: 10px 12px; }
html[data-density="compact"] td, html[data-density="compact"] th { padding: 5px 7px; }
html[data-reduced-motion="reduce"] *, html[data-reduced-motion="reduce"] *::before, html[data-reduced-motion="reduce"] *::after {
  animation-duration: 0.001ms !important; transition-duration: 0.001ms !important;
}

@media (max-width: 680px) {
  .anom-row { grid-template-columns: 1fr; align-items: start; }
}
`
