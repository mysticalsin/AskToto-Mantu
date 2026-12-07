# DESIGN: Mantu Brand DNA Cockpit Upgrade

**Date:** 2026-12-07
**Target:** Métis Operator (`#impact`, `#overview`, `#realtime`, and global navigation shell)
**Reference Standards:** Mantu Brand DNA (`#6600AE`, `#7F00DA`, `#F8F060`, `#1A0033`), Mantu Best (Apple-keynote bar), WCAG AA 4.5:1 contrast gate (`operator/scripts/build-assets.mjs`).

---

## 1. Visual Direction & Brand Fidelity

The Métis Operator console already uses Mantu violet (`#7F00DA` / `#6600AE`) as its primary accent, but the shell still shows a generic letter `"M"` tile, pale low-drama banners, and charcoal-slate dark mode surfaces rather than Mantu Group's authentic executive visual language.

This upgrade brings full Mantu Group visual identity across both Light and Dark themes without breaking any layout, bundle-size, CSP, or contrast contract:

1. **Published Mantu Vector Artwork (`operator/src/render/brand.ts`):**
   - Uses the exact published 4-petal translucent Mantu `"M"` vector geometry from `mantu-mark.svg` (`viewBox="0 0 424 424"`, `preserveAspectRatio="xMidYMid meet"`).
   - Never stretches or distorts the 1:1 aspect ratio.
   - In the sidebar rail and mobile bar, the mark sits inside a crisp white squircle tile (`34px x 34px` in rail, `26px x 26px` in mobile bar) so the authentic `#7F00DA` layered petals render with 100% color fidelity and sharp legibility on both light and dark surfaces.
   - Serves `/assets/mantu-mark.svg` as the SVG favicon in `<head>` so browser tabs display the Mantu mark.

2. **Official Mantu Palette Tokens (`operator/src/spa/css.ts` + `operator/scripts/build-assets.mjs`):**
   - **Primary Purple:** `--mantu-purple: #6600ae`
   - **Bright Purple:** `--mantu-bright: #7f00da`
   - **Accent Yellow:** `--mantu-yellow: #f8f060`
   - **Deep Plum / Dark Canvas:** `--mantu-dark: #1a0033`
   - **Light Mode:**
     - Keeps `--bg: #f8f6fd`, `--surface: #ffffff`, `--map-land: #f0f0f0` (preserving existing asset contract tests).
     - Upgrades primary ink `--ink` to exact Mantu `#1a0033` (18.2:1 on white, 17.0:1 on `--bg`).
     - Adds Mantu Executive Stage gradient (`--mantu-stage-bg: linear-gradient(128deg, #1a0033 0%, #3a0068 58%, #6600ae 100%)`), white stage ink (`#ffffff`), soft lavender stage subcopy (`#e5d6fa`), and Mantu Yellow pill (`#f8f060` fill with `#1a0033` ink, 15.8:1 WCAG AAA).
     - Accent Yellow is **never** rendered as text on white/light backgrounds; it is paired strictly with Deep Plum `#1a0033` (either yellow text on `#1a0033` or `#1a0033` text on `#f8f060`).
   - **Dark Mode (`[data-theme="dark"]`):**
     - Shifts canvas and cards from generic slate to authentic Mantu Deep Plum (`--bg: #10021f`, `--bg-2: #1a0033`, `--surface: #1a0033`, `--surface-2: #240742`, `--border: #36125c`, `--border-2: #4c1d7a`).
     - Crisp `#ffffff` primary ink, `#d8c8f0` secondary ink, `#b4a0d4` muted caption ink (all passing WCAG AA >= 4.5:1 across every surface including `--accent-soft: #2d0e52`).
     - Uses exact Mantu Bright Purple `--accent-fill: #7f00da` with `#ffffff` button ink (6.84:1 contrast).

3. **Executive Keynote Hierarchy ("WOW First"):**
   - **Sidebar Rail:** Adds a 3px top Mantu signature gradient bar (`#6600AE -> #7F00DA -> #F8F060`), crisp Mantu M squircle lockup with `Métis Operator` + `MANTU GROUP` subtitle, and an active nav indicator bar.
   - **Impact ExCom Hero Stage (`#impact`):** Transforms `.imp-hero-banner` into a high-impact Mantu Deep Plum executive stage card featuring:
     - Mantu vector mark badge + `MANTU GROUP · MÉTIS EXCOM COCKPIT` eyebrow.
     - Mantu Accent Yellow (`#F8F060` / `#1A0033`) privacy & ExCom Safe pill.
     - Crisp white Space Grotesk decision headline and lavender subline.
     - Right-side subtle architectural Mantu M vector watermark (`aria-hidden="true"`, clipped cleanly inside the card).
     - Four compact executive callout tiles anchored at the bottom of the stage (Adoption, Messages, AI Spend, and Value / ROI highlighted in Mantu Yellow `#F8F060`).
   - **Business Value & ROI Spotlight KPI Card:** Highlights the 6th KPI card with Mantu Deep Plum accent framing and a Mantu Yellow ROI pill (`#1A0033` ink on `#F8F060`).
   - **Overview ExCom Bridge Strip (`#overview`):** Upgrades `.ov-impact-strip` into a sleek Mantu Deep Plum banner with the Mantu vector mark and a high-contrast Mantu Yellow CTA button (`Open Impact & ExCom`).
   - **Bklit Chart System Harmony (`css-bklit.ts`):**
     - Uses CSS tokens only (zero raw hex literals).
     - Upgrades interactive glass tooltips (`.bk-tooltip`) to Mantu Deep Plum frosted panels with crisp white typography and a Mantu purple/yellow accent border for instant readability over any chart in both light and dark themes.
     - Aligns Funnel, Ring, Waterfall, Heatmap, and Gauge fills to the Mantu Purple + Deep Plum + Live Emerald semantic spectrum.
   - **ExCom Print / PDF Fidelity:** Enables `print-color-adjust: exact` on `.imp-hero-banner` and key executive badges so boardroom PDF exports preserve Mantu brand colors.

---

## 2. Verification Plan

1. **Automated Contrast Gate:** Run `node operator/scripts/build-assets.mjs` to confirm all WCAG AA 4.5:1 pairs pass in both Light and Dark themes.
2. **Unit & Contract Suites:** Run `shell.test.ts`, `assets.test.ts`, `ui.console.test.ts`, `bklit-charts.test.ts`, `impact.test.ts`, `overview.test.ts`, `realtime.test.ts`, `rbac-matrix.test.ts`, and `client-bundle.contract.test.ts` (zero inline `style=`, zero em dashes, zero raw hex in `IMPACT_CSS` / `BKLIT_CSS`).
3. **Playwright Visual & Aspect-Ratio Verification (Light + Dark + ExCom):**
   - Assert Mantu SVG logo rendered bounding box has `width / height` ratio within `0.95..1.05` (exact 1:1 square aspect ratio, zero distortion) on both light and dark surfaces.
   - Capture full-page screenshots of `#impact` (Light, Dark, ExCom Mode), `#overview` (Light + Dark), and `#realtime` (Dark) and visually inspect every image before deploying.
4. **Live Deploy & Smoke Test:** Deploy to Cloudflare (`metis-operator.tony-walteur.workers.dev`), check `wrangler versions view` secrets/vars, and pass `smoke.mjs`.
