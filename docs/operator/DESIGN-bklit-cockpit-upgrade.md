# DESIGN: Bklit-Inspired Top 7 Data Visualization Upgrade for Metis Cockpit

## Goal
Elevate the Metis Operator cockpit (`#impact`, `#overview`, `#realtime`) to flagship executive polish by adapting the top 7 highest-impact components from [bklit.com/docs/components](https://bklit.com/docs/components) into zero-dependency, SSR-first SVG + CSS + vanilla TypeScript interactive primitives.

## Top 7 Selected Bklit Components & Cockpit Placement

| # | Bklit Component | Cockpit Placement | Data Source (Real D1, Zero Content) | Interactive Capabilities |
|---|---|---|---|---|
| 1 | **Funnel Chart** (`funnel-chart`) | `#impact` Adoption Funnel | 5-stage adoption funnel (`Provisioned -> Installed -> Activated -> Habitual -> Champion`) | Multi-layer halo trapezoids, staggered entrance, hover dim-others spotlight, step conversion connectors, glassmorphic tooltip |
| 2 | **Composed Chart** (`composed-chart`) | `#impact` Daily Active Users & Message Volume | Daily `messages` (gradient bars) + `activeUsers` (smooth cubic Bezier area + line) | Shared time axis, dashed horizontal gridlines, hover vertical crosshair + magnetic focus dots + floating multi-metric tooltip |
| 3 | **Ring Chart** (`ring-chart`) | `#impact` Executive Adoption Health & `#overview` Fleet Pulse | 3 concentric rounded-cap rings: Licensed %, Active Adoption %, Habitual/Efficiency % | Animated `stroke-dashoffset` sweep, hover isolates ring and dynamically updates center KPI readout, interactive legend |
| 4 | **Waterfall Chart** (`waterfall-chart`) | `#impact` ExCom Value & ROI Bridge | `Productivity Value (+)` + `License Displacement (+)` - `AI Spend (-)` = `Net Value (=)` | Floating step bars, dashed running-total connectors, semantic gain/loss/total tokens, hover tooltip, honest unconfigured state |
| 5 | **Heatmap Chart** (`heatmap-chart`) | `#impact` Weekly Retention Cohorts | Cohort retention matrix (`W0..W5`) | Rounded cells, 5-level intensity ramp, interactive legend level highlighting, floating cohort detail tooltip |
| 6 | **Live Line Chart** (`live-line-chart`) | `#realtime` Live Telemetry Strip & `#overview` Live Seats | 24h heartbeat/ask stream (`hours24`) + live `metis:live` updates | Smooth gradient area + glowing stroke, animated pulsing live beacon ring at latest point, dashed average baseline, hover scrub crosshair |
| 7 | **Gauge Chart + Sparkline** (`gauge-chart`, `sparkline`) | `#impact` Cache & Local Efficiency Gauge + all KPI Sparklines (`#impact`, `#overview`) | Cache hit % / zero-cost share % + daily KPI series | 220-degree notched radial sweep gauge with center metric; gradient-area smooth sparklines with interactive hover crosshair scrub |

## Architecture & Engineering Constraints
- **Pure Isomorphic SVG Engine (`operator/src/bklit-charts.ts`):** Pure TypeScript functions returning clean SVG/HTML with zero DOM dependencies (works identically in Cloudflare Worker SSR and browser SPA rerenders).
- **Zero Inline `style=` Attributes:** All animations, colors, gradients, and layout live in `operator/src/spa/css-bklit.ts` using existing CSS custom properties (`--accent`, `--live`, `--ok`, `--warn`, `--danger`, `--chart-scale-01..05`, `--surface`, `--hair`, `--ink`, `--ink2`, `--ink3`, `--mono`). Zero hex literals in `css-bklit.ts` and `css-impact.ts`.
- **Single Lightweight Interaction Controller (`operator/client/bklit-interact.ts`):** Delegated hover/scrub/focus wiring (< 5 KB minified) handling crosshairs, magnetic focus dots, ring center readout swap, funnel spotlight dimming, heatmap legend filtering, and viewport-clamped glassmorphic tooltips.
- **Privacy & Honesty:** Zero message content, zero PII in ExCom mode, zero fabricated data (missing values render cleanly as `not reported` or empty baselines).
- **Motion & Accessibility:** `prefers-reduced-motion: reduce` disables all entrance/pulse animations; every interactive chart exposes `role="img"` + `aria-label` + keyboard focus support.
- **Performance Budget:** Zero external npm libraries, < 15 KB total client bundle delta, < 2 ms SSR render time on Cloudflare Workers.
