---
project: Métis
type: operator-design-spec
surface: metis-operator (#impact)
audience: owner, admins, ExCom (via 1-click ExCom Presentation Mode)
status: active
---

# Métis Operator: Impact, Cost & Change Management Dashboard (`#impact`)

## 1. Purpose

Give the Métis owner a single, honest, D1-backed executive control surface to:

1. Track **active users** (DAU, WAU, MAU, stickiness DAU/MAU and WAU/MAU, daily trends, and weekly retention cohorts).
2. Track **message volume and workflow depth** (asks sent, recaps generated, listening sessions, CRM pushes landed, question-type taxonomy) with **zero message content** anywhere in the payload or UI.
3. Track **AI spend and unit economics** (estimated spend, cost per active user, cost per message, prompt cache hit rate and cache savings, provider/model breakdown, local/CLI zero-cost vs funded cloud split, and metering completeness).
4. Drive **change management** with a 5-stage adoption funnel (Provisioned -> Installed -> Activated -> Habitual -> Champion), bottleneck detection, and a named enablement roster grouped by adoption cohort (Champions, Habitual, Needs Enablement, At Risk / Dormant, Invited Not Installed).
5. Showcase **business value to ExCom** in 1 click: **ExCom Presentation Mode** strips all individual user PII and switches to a clean boardroom view (aggregated by group and country), with hours saved, productivity value, optional license displacement value (e.g. Demodesk benchmark configured in Settings, never invented), ROI multiple, print/PDF layout, Markdown brief copy, and CSV/XLSX exports.

## 2. Hard Invariants

- **Zero message content:** `operator/src/impact.ts` never reads, projects, returns, or renders `prompt_cipher`, `prompt_iv`, `preview`, or raw event `detail` text. Every metric is derived strictly from timestamps, device/user IDs, counts, token meters, closed taxonomy labels (`question_type`), outcomes, ratings, and CRM statuses.
- **Dual privacy boundary:**
  - `mode=change` (default): Owner/Admin Change Management view with named enablement rows (zero message content).
  - `mode=excom`: 1-click ExCom Presentation Mode. Both the UI and `GET /v1/admin/impact.json?mode=excom` strip every individual user row (`users: []`, `privacyMode: 'excom-aggregated'`), leaving only aggregated group, country, funnel, cohort, cost, and value rollups.
- **No fake data, no invented rates:**
  - Real zero renders as `0`.
  - Unreported/unconfigured values stay `null` and render as `"not reported"` or `"set in Settings"`.
  - Productivity value requires `hourlyRate` stored in `operator_settings`.
  - License displacement value requires `replacedToolMonthlyPerSeat` stored in `operator_settings` (optional, `null` by default).
  - Synthetic seats (`usage-*`, `usage-import`) are excluded via `isRealSeat`.
- **Visual language & token discipline:**
  - Uses existing Amaris Fit Studio / Shoey CSS custom properties (`var(--bg)`, `var(--surface)`, `var(--surface-2)`, `var(--border)`, `var(--ink)`, `var(--ink-2)`, `var(--ink-3)`, `var(--accent)`, `var(--accent-fill)`, `var(--accent-soft)`, `var(--accent-text)`, `var(--ok)`, `var(--warn)`, `var(--danger)`, `var(--info)`, `var(--data-1..4)`, `var(--font-display)`, `var(--font-body)`, `var(--font-mono)`).
  - Zero raw hex literals in `css-impact.ts`.
  - Full Light and Dark theme parity plus dedicated `@media print` boardroom styles.
  - Zero em dashes anywhere in UI copy, exports, or code comments.
- **Security & RBAC:**
  - `GET /v1/admin/impact.json` is Access-gated (`auth: 'admin'`) with `Cache-Control: no-store`, registered in `routes/index.ts` and covered in `routes/rbac-matrix.test.ts`.
  - Export tables `impact_groups` (ExCom-safe aggregated) and `impact_users` (Change Management roster, zero content) stream through the audited `/v1/admin/export.csv` and `/v1/admin/export.xlsx` endpoints with formula-injection protection.

## 3. Information Architecture

### Navigation
- Section: `Analytics` (`operator/src/nav.ts`)
- Nav ID: `impact` (label: `Impact & ExCom`, icon: `trending-up`)
- URL hash: `#impact` (pathname alias `/impact` in `CONSOLE_PATHS`)

### Top Action Bar
- **Window selector:** `7d` | `30d` | `90d` (default `30d`, pre-rendered in first paint via `DashboardPayload.impact` and refreshed live via `GET /v1/admin/impact.json?days=N&mode=...`).
- **Privacy mode toggle:** `Change Management` (default) | `ExCom Mode (No PII)`.
- **Board export actions:** `Copy ExCom Brief`, `Print / PDF`, `Export Groups (XLSX)`, `Export Groups (CSV)`, and in Change Management mode `Export Roster (CSV)`.

### Page Sections (Top to Bottom)

1. **Executive Headline Banner (ExCom Narrative Strip)**
   - Concise auto-generated summary grounded strictly in real numbers from the selected window (active users, adoption rate, messages sent without content, estimated spend, hours saved, value/ROI when configured).
   - Privacy badge confirming `Zero message content tracked` (+ `Zero PII` in ExCom Mode).

2. **Hero KPI Grid (6 Metric Cards)**
   - **Active Users (MAU / Window)** with `DAU`, `WAU`, `DAU/MAU` stickiness %, and prior-period delta.
   - **Messages Sent (No Content)** with messages per active user, daily average, and prior-period delta.
   - **Workflow Outputs** showing Meeting Recaps, CRM Pushes Landed, and CRM success %.
   - **AI Spend & Unit Cost** showing total est. USD spend, cost per active user, cost per message, and token metering coverage %.
   - **Cache & Local Efficiency** showing prompt cache hit %, estimated USD saved by caching, and zero-cost CLI/local share %.
   - **Business Value & ROI** showing Hours Saved, annualized run-rate, combined productivity + license displacement value (when configured), and ROI multiple (`Nx`) when both value and spend > 0.

3. **Adoption & Change Management Funnel + Daily Activity Trend (2-Column Pair)**
   - **5-Stage Funnel Card:** Provisioned/Invited -> Installed -> Activated (>= 1 message or recap) -> Habitual (>= 3 active days in 14d or >= 10 messages in window) -> Champion (>= 5 active days in 14d and >= 25 messages or >= 3 recaps/CRM pushes). Shows count, conversion % from prior stage, % of provisioned, and a **Top Bottleneck** callout.
   - **Daily Activity Trend Card:** Dual-series SVG chart (Daily Active Users + Daily Messages) over the selected window, plus summary stats (peak day, active days, average msgs/day).

4. **Retention Cohorts & Usage Depth (2-Column Pair)**
   - **Weekly Retention Cohort Matrix:** Users grouped by `first_seen` week (up to 6 recent cohorts) across `W0`, `W+1`, `W+2`, `W+3`, `W+4`, shaded with semantic intensity classes (`var(--accent-soft)` / `var(--accent-fill)` opacity steps) and honest `n` cohort sizes.
   - **Engagement Distribution & Workflow Mix:**
     - User intensity tiers (Champions, Habitual, Light, Dormant).
     - Mode mix (Ask, Screen/Capture, Recap, CRM, Listen) and closed-taxonomy Question-Type breakdown (counts only, zero text).
     - Quality & reliability strip (answer success %, positive rating %, median latency).

5. **Unit Economics & Cost Governance (2-Column Pair)**
   - **Provider & Model Economics Table:** Provider, model, messages, reported tokens, cache hit %, estimated spend, cost per message, estimated cache savings.
   - **Value Breakdown & ROI Ledger:** Explicit line-by-line audit of how ExCom value is calculated:
     - Meeting time saved (recaps x model formula = hours saved)
     - Hourly value (`hourlyRate` from Settings, or prompt to set it)
     - License displacement (`replacedToolMonthlyPerSeat` x licensed active seats, or prompt to set it)
     - Less AI spend in window -> Net Value and ROI multiple.

6. **Group / BU & Country Scorecards (2-Column Pair)**
   - **Group / Business Unit Scorecard:** Group name, tier, provisioned seats, active users, adoption %, habitual %, messages, recaps, CRM landed, est. spend, cost/active user, hours saved.
   - **Country Scorecard:** Country, active users, adoption %, messages, recaps, est. spend, cost/active user.

7. **Change Management Enablement Roster (Hidden in ExCom Mode)**
   - **Cohort Filter Pills** with live counts: `All`, `Champion`, `Habitual`, `Needs enablement`, `At risk`, `Invited not installed`.
   - **Search + Sort Controls** (filter by user/group/country; sort by messages, spend, last active, active days).
   - **Roster Table:** User (verified/SSO email or hostname), Group, Country, Stage pill, Messages (7d / window), Active Days, Recaps, CRM Pushes, Est. Spend, Last Active, Recommended Action (e.g. "Nominate as peer coach", "Run 15-min recap + CRM walkthrough", "Re-engage after 7d+ silence", "Follow up on pending install").

## 4. Data Model & Backend Architecture

### New / Extended Files
- `operator/src/impact.ts`: Pure computation module (`buildImpactReport(input)`). Computes every KPI, funnel stage, retention cohort, unit economics table, group/country scorecard, and user adoption roster from real store rows, strictly without prompt content.
- `operator/src/routes/impact.ts`: Registers `GET /v1/admin/impact.json` (`?days=7|30|90&mode=change|excom`) with admin auth, `no-store` headers, and zero-PII enforcement when `mode=excom`.
- `operator/src/routes/settings-store.ts`: Adds optional `replacedToolMonthlyPerSeat: number | null` (0 to 5000, default `null`) and `replacedToolName: string | null` (max 60 chars, default `null`) so Tony can record e.g. `Demodesk` and `39` in Settings without ever hardcoding a fake assumption.
- `operator/src/dashboard.ts`: Includes `impact: ImpactReport` (default 30-day Change Management snapshot) in `DashboardPayload` so initial SSR paint of `#impact` is instant and consistent with `/v1/admin/dashboard`.
- `operator/src/export/tables.ts`: Adds `impact_groups` (ExCom-safe group scorecard) and `impact_users` (Change Management roster, zero content) to `EXPORT_TABLES`.
- `operator/src/render/pages/impact.ts`: Server + client shared HTML renderer (`renderImpact(data, ctx)` and `renderImpactContent(report, ctx)`).
- `operator/src/spa/css-impact.ts`: Scoped styles for `#impact`, ExCom Presentation Mode (`body.excom-present`), and `@media print`.
- `operator/client/pages/impact.ts`: Interactive client wiring (window switcher, 1-click ExCom Mode toggle, cohort filters, search, sort, Copy ExCom Brief, Print/PDF trigger).

## 5. Verification Plan

1. Unit tests for `operator/src/impact.ts`:
   - Zero-content guarantee (secret/prompt sentinel strings placed in `prompt_cipher`, `preview`, `event.detail` never appear anywhere in `ImpactReport`).
   - ExCom mode strips all PII (`users: []`, no emails/hostnames/deviceIds anywhere in serialized JSON).
   - Honest zero vs `null` handling (unconfigured `hourlyRate` and `replacedToolMonthlyPerSeat` stay `null`, never fabricated).
   - Funnel stage classification (Provisioned, Installed, Activated, Habitual, Champion, At-Risk/Dormant) and conversion math.
   - Weekly cohort retention math, unit economics (cost/user, cost/msg, cache savings), group and country rollups.
   - Synthetic seats (`usage-*`) excluded.
2. Route & RBAC tests:
   - `GET /v1/admin/impact.json` auth (401 unauth), `?days=7|30|90`, `?mode=excom` zero-PII, `Cache-Control: no-store`.
   - `RBAC_MATRIX` updated in `operator/src/routes/rbac-matrix.test.ts`.
   - CSV & XLSX export tests for `impact_groups` and `impact_users`.
3. Render & SPA tests:
   - `operator/src/render/pages/impact.test.ts` (zero em dashes, zero hex literals, ExCom mode hides roster and PII, empty state explains why it is empty).
   - Rebuild SPA bundle via `node operator/scripts/build-client.mjs` and verify `client-bundle.contract.test.ts`, `shell.test.ts`, `ui.console.test.ts`, `tsc` (server + client), and full `vitest` suite.
