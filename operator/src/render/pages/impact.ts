/**
 * ExCom Value, Cost & Change Management dashboard renderer (`#impact`).
 *
 * Shared between Worker SSR and the browser SPA client. Zero inline `style=` attributes, zero
 * em dashes, zero message content, and zero individual PII when `privacyMode === 'excom-aggregated'`.
 *
 * Structure (E4 - E9):
 *  - Toolbar (window selector, privacy mode or Read-Only Viewer badge, Download Board Pack XLSX,
 *    Copy Exec Brief, Print / Save PDF, CSV/XLSX exports)
 *  - Cross-filter chips bar (BU, Funnel stage, Country)
 *  - 3 clean sub-tabs:
 *      1. Executive Brief (default): Narrative Verdict + What Changed + Actions, 4 non-duplicated
 *         Hero KPIs in EUR (with explicit FX), Rollout Target Bar, 5-Stage Funnel + Daily Composed
 *         Chart (dual axes), Value Waterfall & EUR ROI Ledger, Sortable BU RAG Scorecard.
 *      2. Adoption & Enablement: License Waste & Reclamation Card, Adoption Rings, Weekly Retention
 *         Cohort Heatmap, Usage Depth, Geographic Footprint Map + Country Table, Deployed Fleet
 *         Versions, and Change Management Roster (hidden in ExCom / Viewer mode).
 *      3. AI Unit Economics: Data Coverage Banner (retention + truncation disclosure), 3 Fixed-Metric
 *         Efficiency Gauges (Prompt Cache Hit %, Zero-Cost Local Share %, Token Metering Coverage %),
 *         Provider & Model Unit Economics Table (reporting currency + USD ref), Daily Spend Trend.
 */
import type { Role } from '../../access'
import {
  bklitComposedChart,
  bklitFunnelChart,
  bklitGaugeChart,
  bklitHeatmapChart,
  bklitRingChart,
  bklitSparkline,
  bklitWaterfallChart,
  type BklitWaterfallStep
} from '../../bklit-charts'
import { choroplethMini } from '../../charts'
import type { DashboardPayload } from '../../dashboard'
import type {
  AdoptionStage,
  ImpactCohortRow,
  ImpactCountryRow,
  ImpactDailyPoint,
  ImpactFleetSummary,
  ImpactFunnelStage,
  ImpactGroupRow,
  ImpactProviderRow,
  ImpactReport,
  ImpactUserRow,
  ImpactWindowDays,
  RagStatus
} from '../../impact'
import { esc, mantuMarkSvg, pageHeader, relativeTime as ago, type RenderCtx } from '../index'
import { infoTip, percentBar, when } from './_shared'

export type ImpactTab = 'brief' | 'adoption' | 'economics'

export interface RenderImpactOpts {
  role?: Role
  activeTab?: ImpactTab
}

const NONE = '-'

function fmtInt(n: number): string {
  return Math.round(n).toLocaleString('en-US')
}

function currencySym(currency: string): string {
  switch (currency) {
    case 'EUR':
      return '€'
    case 'GBP':
      return '£'
    case 'CAD':
      return 'C$'
    case 'CHF':
      return 'CHF '
    default:
      return '$'
  }
}

function fmtUsd(n: number | null, decimals = 2): string {
  if (n == null) return 'not reported'
  if (n > 0 && n < Math.pow(10, -decimals)) return `<$${Math.pow(10, -decimals).toFixed(decimals)}`
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`
}

function fmtCurrency(n: number | null, currency: string, decimals = 2): string {
  if (n == null) return 'not reported'
  const sym = currencySym(currency)
  const abs = Math.abs(n)
  const minStep = Math.pow(10, -decimals)
  if (abs > 0 && abs < minStep) return `${n < 0 ? '-' : ''}<${sym}${minStep.toFixed(decimals)}`
  const formatted = abs.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
  })
  return n < 0 ? `-${sym}${formatted}` : `${sym}${formatted}`
}

function fmtMoney(n: number | null, currency: string): string {
  if (n == null) return 'set in Settings'
  return fmtCurrency(n, currency, 0)
}

function fmtPct(n: number | null): string {
  return n == null ? 'not reported' : `${n}%`
}

function fmtDelta(n: number | null, suffix = 'vs prior'): string {
  if (n == null) return ''
  const sign = n > 0 ? '+' : ''
  const cls = n > 0 ? 'imp-delta up' : n < 0 ? 'imp-delta down' : 'imp-delta flat'
  return `<span class="${cls}">${sign}${n}% ${esc(suffix)}</span>`
}

function fmtDeltaPts(n: number | null): string {
  if (n == null) return '<span class="imp-delta flat">new</span>'
  const sign = n > 0 ? '+' : ''
  const cls = n > 0 ? 'imp-delta up' : n < 0 ? 'imp-delta down' : 'imp-delta flat'
  return `<span class="${cls}">${sign}${n} pts</span>`
}

function fmtTokens(n: number | null): string {
  if (n == null) return 'not reported'
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
  return String(n)
}

function fmtMs(ms: number | null): string {
  if (ms == null) return 'not reported'
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${Math.round(ms)}ms`
}

function winTag(days: ImpactWindowDays): string {
  return days === 'all' ? 'all time' : `${days}d`
}

function stageLabel(stage: AdoptionStage): string {
  switch (stage) {
    case 'champion':
      return 'Champion'
    case 'habitual':
      return 'Habitual'
    case 'activated':
      return 'Activated'
    case 'installed':
      return 'Installed'
    case 'dormant':
      return 'At risk'
    case 'invited':
      return 'Invited'
  }
}

function stageClass(stage: AdoptionStage): string {
  return `imp-stage ${stage}`
}

function ragPill(rag: RagStatus): string {
  const label = rag === 'green' ? 'On track' : rag === 'amber' ? 'Watch' : 'At risk'
  return `<span class="imp-rag rag-${rag}">${label}</span>`
}

function ragSortRank(rag: RagStatus): number {
  return rag === 'red' ? 0 : rag === 'amber' ? 1 : 2
}

function fxCaption(currency: string, fxRateUsed: number): string {
  return currency === 'USD' ? 'Reporting currency: USD (1 USD = 1.00 USD)' : `FX: 1 USD = ${fxRateUsed} ${currency}`
}

function renderNarrativeCard(report: ImpactReport, isExcom: boolean, isViewer: boolean): string {
  const days = report.windowDays
  const winDisplay = days === 'all' ? 'All time' : `last ${days} days`
  const narrative = report.narrative
  const changedItems = (narrative?.whatChanged || []).length
    ? narrative.whatChanged.map((line) => `<li>${esc(line)}</li>`).join('')
    : '<li>Collecting baseline period comparisons as usage accumulates.</li>'

  const actionsHtml = (narrative?.actionsNeeded || []).length
    ? narrative.actionsNeeded
        .map((act) => {
          const sevLabel = act.severity === 'high' ? 'High' : act.severity === 'medium' ? 'Medium' : 'Low'
          const body = `<span class="imp-sev sev-${esc(act.severity)}">${sevLabel}</span>
            <span class="imp-act-copy"><strong>${esc(act.title)}</strong><small>${esc(act.detail)}</small></span>
            ${act.filterBu ? `<span class="imp-act-cta">Filter ${esc(act.filterBu)}</span>` : ''}`
          if (act.filterBu) {
            return `<button type="button" class="imp-act-item is-clickable" data-filter-bu="${esc(act.filterBu)}">${body}</button>`
          }
          return `<div class="imp-act-item">${body}</div>`
        })
        .join('')
    : '<div class="imp-act-item"><span class="imp-sev sev-low">OK</span><span class="imp-act-copy"><strong>No urgent blockers</strong><small>Adoption and unit economics are tracking cleanly.</small></span></div>'

  const viewerPill = isViewer ? '<span class="imp-viewer-badge" data-viewer-badge>ExCom Read-Only View</span>' : ''

  return `<article class="card imp-hero-banner" data-impact-banner data-impact-narrative>
    <div class="imp-hero-watermark-wrap" aria-hidden="true">${mantuMarkSvg({ className: 'imp-hero-watermark', tone: 'watermark' })}</div>
    <div class="imp-banner-top">
      <div class="imp-brand-lockup">
        <span class="imp-brand-tile" data-mantu-logo>${mantuMarkSvg({ className: 'mantu-mark-svg', label: 'Mantu Group' })}</span>
        <span class="imp-brand-eyebrow">Mantu Group · Métis ExCom Brief</span>
      </div>
      <div class="imp-banner-meta">
        ${viewerPill}
        <span class="imp-privacy-badge" data-privacy-badge>Zero message content${isExcom ? ' · Zero PII (ExCom Safe)' : ' · Metadata & counts only'}</span>
        <span class="imp-window-tag">Window: ${esc(winDisplay)}</span>
        <span class="imp-window-tag" data-live-updated>Updated ${esc(when(report.generatedAt))}</span>
      </div>
    </div>
    <h2 class="imp-headline">${esc(narrative?.verdict || report.summary.headline)}</h2>
    <p class="imp-subline">${esc(report.summary.subline)}</p>
    <div class="imp-narrative-grid">
      <div class="imp-narrative-col">
        <p class="imp-narrative-label">What changed this period</p>
        <ul class="imp-narrative-list">${changedItems}</ul>
      </div>
      <div class="imp-narrative-col">
        <p class="imp-narrative-label">Top actions and decisions needed</p>
        <div class="imp-act-list">${actionsHtml}</div>
      </div>
    </div>
  </article>`
}

function renderHeroKpis(report: ImpactReport, isViewer: boolean): string {
  const a = report.adoption
  const u = report.usage
  const c = report.cost
  const v = report.value
  const days = report.windowDays
  const cur = v.currency

  const dailyUsersSeries = u.daily.map((d) => d.activeUsers)
  const dailyRecapSeries = u.daily.map((d) => d.recaps)
  const fxNote = fxCaption(cur, v.fxRateUsed)

  const netValText = v.netValueWindow != null ? fmtMoney(v.netValueWindow, cur) : 'Not set'
  const netValSub =
    v.netValueWindow != null
      ? `${fxNote} · ${v.annualizedTotalValue != null ? `${fmtMoney(v.annualizedTotalValue, cur)}/yr gross` : 'window net'}`
      : isViewer
        ? `${fxNote} · Ask an admin to configure hourly rate`
        : `${fxNote} · <a href="#settings" class="imp-inline-link">Set hourly rate in Settings</a>`

  const roiMain = v.roiMultiple != null ? `${v.roiMultiple}x` : 'Not set'
  const roiSub =
    v.roiMultiple != null
      ? `Gross ${fmtMoney(v.totalValueWindow, cur)} vs ${fmtCurrency(c.spendInCurrency, cur)} AI spend`
      : `AI spend ${fmtCurrency(c.spendInCurrency, cur)} (${fmtUsd(c.totalSpendUsd)} USD)`

  return `<div class="imp-kpis imp-kpis-4" data-impact-kpis>
    <article class="card kpi">
      <div class="kpi-top">
        <h3>Active Adoption${infoTip('Active Adoption', 'Percentage of provisioned users who sent at least one ask, meeting recap, voice action, or CRM push in this period. Passive installs are counted separately as Seen.')}</h3>
        ${fmtDelta(a.activeDeltaPct)}
      </div>
      <div class="n">${esc(fmtPct(a.adoptionRatePct))}</div>
      <div class="sub">${fmtInt(a.activeInWindow)} active / ${fmtInt(a.provisionedUsers)} provisioned · ${fmtInt(a.seenInWindow)} seen via heartbeat</div>
      ${bklitSparkline(dailyUsersSeries, { id: `u-${days}`, unitLabel: 'active users', labels: u.daily.map((d) => d.label) })}
    </article>

    <article class="card kpi imp-kpi-value">
      <div class="kpi-top">
        <h3>Net Value (${esc(cur)})${infoTip('Net Value', `Time-saved productivity value plus replaced license savings minus AI provider spend, converted at 1 USD = ${v.fxRateUsed} ${cur}.`)}</h3>
        <span class="pill">${esc(cur)}</span>
      </div>
      <div class="n">${esc(netValText)}</div>
      <div class="sub">${netValSub}</div>
      <div class="imp-kpi-foot">Spend: ${esc(fmtCurrency(c.spendInCurrency, cur))} (${esc(fmtUsd(c.totalSpendUsd))} USD)</div>
    </article>

    <article class="card kpi">
      <div class="kpi-top">
        <h3>ROI Multiple${infoTip('ROI Multiple', 'Gross monetized business value divided by converted AI provider spend over the selected period.')}</h3>
        ${v.roiMultiple != null ? `<span class="imp-roi-pill">${v.roiMultiple}x ROI</span>` : '<span class="pill">needs rate</span>'}
      </div>
      <div class="n">${esc(roiMain)}</div>
      <div class="sub">${esc(roiSub)}</div>
      <div class="imp-kpi-foot">DAU ${a.dau} · WAU ${a.wau} · MAU ${a.mau} · Stickiness ${esc(fmtPct(a.dauMauStickinessPct))}</div>
    </article>

    <article class="card kpi">
      <div class="kpi-top">
        <h3>Hours Saved${infoTip('Hours Saved', 'Conservative meeting write-up time saved: 20% of meeting duration, capped between 5 and 30 minutes per recap.')}</h3>
        ${fmtDelta(u.messagesDeltaPct, 'msgs')}
      </div>
      <div class="n">${v.hoursSavedWindow}h</div>
      <div class="sub">${v.annualizedHoursSaved}h/yr run-rate · ${fmtInt(u.recapsWindow)} recaps · ${fmtInt(u.messagesWindow)} msgs</div>
      ${bklitSparkline(dailyRecapSeries, { id: `r-${days}`, unitLabel: 'recaps', labels: u.daily.map((d) => d.label) })}
    </article>
  </div>`
}

function renderTargetsBar(report: ImpactReport, isViewer: boolean): string {
  const t = report.targets
  const a = report.adoption
  const actualAdoption = a.adoptionRatePct ?? 0
  const actualHabitual = a.provisionedUsers > 0 ? Math.round((a.habitualUsers / a.provisionedUsers) * 1000) / 10 : 0
  const adjustLink = isViewer ? '' : `<a class="imp-inline-link" href="#settings">Adjust targets in Settings</a>`

  return `<article class="card imp-targets-card" data-impact-targets>
    <div class="imp-card-head">
      <p class="eyebrow mg-0">Rollout Target Progress${infoTip('Rollout Targets', 'Actual Active Adoption and Habitual Usage compared against the rollout goals configured in Operator Settings.')}</p>
      ${adjustLink}
    </div>
    <div class="imp-targets-grid">
      <div class="imp-target-item">
        <div class="imp-target-meta">
          <span>Active Adoption vs ${t.adoptionPct}% target</span>
          <strong>${actualAdoption}% <small class="muted">(${t.adoptionProgressPct}% of goal)</small></strong>
        </div>
        <div class="imp-target-track">${percentBar(t.adoptionProgressPct, 'imp-target-fill fill-adoption')}</div>
      </div>
      <div class="imp-target-item">
        <div class="imp-target-meta">
          <span>Habitual Users vs ${t.habitualPct}% target</span>
          <strong>${actualHabitual}% <small class="muted">(${t.habitualProgressPct}% of goal)</small></strong>
        </div>
        <div class="imp-target-track">${percentBar(t.habitualProgressPct, 'imp-target-fill fill-habitual')}</div>
      </div>
    </div>
  </article>`
}

function renderDualActivityChart(daily: ImpactDailyPoint[], windowDays: ImpactWindowDays): string {
  return bklitComposedChart(
    daily.map((d) => ({
      label: d.label,
      bars: d.messages,
      line: d.activeUsers,
      extra: d.recaps > 0 ? `${d.recaps} recaps` : undefined
    })),
    {
      id: `imp-${windowDays}`,
      barLabel: 'messages',
      lineLabel: 'active users',
      ariaLabel: 'Daily messages (left axis) and active users (right axis)'
    }
  )
}

function renderFunnel(stages: ImpactFunnelStage[], bottleneck: string | null): string {
  return bklitFunnelChart(stages, bottleneck)
}

function renderCohorts(cohorts: ImpactCohortRow[]): string {
  if (!cohorts.length) {
    return '<div class="empty">No weekly user cohorts yet. Cohorts appear once seats report their first heartbeat.</div>'
  }
  return bklitHeatmapChart(
    cohorts.map((c) => ({ label: c.weekLabel, size: c.size, cells: c.retentionPct })),
    ['Week 0', 'Week +1', 'Week +2', 'Week +3', 'Week +4']
  )
}

function renderAdoptionRings(report: ImpactReport): string {
  const a = report.adoption
  const base = Math.max(1, a.provisionedUsers)
  const licensedPct = Math.round((a.licensedUsers / base) * 100)
  const activePct = a.adoptionRatePct ?? Math.round((a.activeInWindow / base) * 100)
  const habitualPct = Math.round((a.habitualUsers / base) * 100)
  return bklitRingChart(
    [
      {
        id: 'licensed',
        label: 'Licensed seats',
        pct: licensedPct,
        valueText: `${licensedPct}%`,
        detail: `${a.licensedUsers} of ${a.provisionedUsers} provisioned`,
        tone: 'accent'
      },
      {
        id: 'active',
        label: 'Active adoption',
        pct: activePct,
        valueText: `${activePct}%`,
        detail: `${a.activeInWindow} active · ${a.seenInWindow} seen`,
        tone: 'live'
      },
      {
        id: 'habitual',
        label: 'Habitual users',
        pct: habitualPct,
        valueText: `${habitualPct}%`,
        detail: `${a.habitualUsers} habitual · ${a.champions} champions`,
        tone: 'info'
      }
    ],
    {
      centerValue: `${activePct}%`,
      centerLabel: 'Adopted',
      ariaLabel: 'Licensed, active, and habitual adoption rings'
    }
  )
}

function renderFixedEfficiencyGauges(report: ImpactReport): string {
  const c = report.cost
  const cur = c.currency
  const cacheSub =
    c.cacheSavedInCurrency != null
      ? `Saved ${fmtCurrency(c.cacheSavedInCurrency, cur)} (${fmtTokens(c.totalTokensReported)} tok)`
      : 'No cache savings reported yet'
  const localSub = `${fmtInt(c.cliZeroCostAsks)} on-device / CLI asks`
  const meterSub = `${fmtInt(c.asksWithTokens)} / ${fmtInt(report.usage.messagesWindow)} metered msgs`

  return `<div class="imp-gauges-3" data-impact-gauges>
    <div class="imp-gauge-card">
      ${bklitGaugeChart(c.cacheHitPct, {
        label: 'Prompt Cache Hit',
        subLabel: cacheSub,
        ariaLabel: 'Prompt cache hit percentage'
      })}
    </div>
    <div class="imp-gauge-card">
      ${bklitGaugeChart(c.cliZeroCostSharePct, {
        label: 'Zero-Cost Local Share',
        subLabel: localSub,
        ariaLabel: 'Zero-cost on-device and CLI share'
      })}
    </div>
    <div class="imp-gauge-card">
      ${bklitGaugeChart(c.meteringCoveragePct, {
        label: 'Metering Coverage',
        subLabel: meterSub,
        ariaLabel: 'Token metering coverage percentage'
      })}
    </div>
  </div>`
}

function renderDataCoverageBanner(report: ImpactReport): string {
  const dc = report.dataCoverage
  const truncBadge = dc.truncated
    ? `<span class="imp-trunc-badge" data-coverage-truncated>Truncated sources: ${esc(dc.truncatedSources.join(', '))}</span>`
    : '<span class="pill up">Complete coverage</span>'
  return `<article class="card imp-coverage-banner${dc.truncated ? ' is-truncated' : ''}" data-impact-coverage>
    <div class="imp-coverage-copy">
      <strong>Data Retention &amp; Coverage</strong>
      <span class="muted">Events retained ${dc.eventsRetentionDays}d, asks retained ${dc.asksRetentionDays}d, heartbeats retained ${dc.pulsesRetentionDays}d · ${fmtInt(dc.totalAsksCounted)} asks counted across SQL rollups.</span>
    </div>
    ${truncBadge}
  </article>`
}

function renderValueWaterfall(report: ImpactReport): string {
  const v = report.value
  const c = report.cost
  const cur = v.currency
  const prod = v.productivityValueWindow ?? 0
  const disp = v.licenseDisplacementWindow ?? 0
  const spend = c.spendInCurrency ?? 0
  if (prod === 0 && disp === 0 && spend === 0) {
    return '<div class="empty">Configure blended hourly rate or replaced tool below to plot the ExCom Value Bridge.</div>'
  }
  const net = prod + disp - spend
  const steps: BklitWaterfallStep[] = [
    {
      label: 'Productivity',
      amount: prod,
      kind: 'gain',
      formatted: prod > 0 ? `+${fmtMoney(prod, cur)}` : fmtMoney(0, cur),
      detail: `${v.hoursSavedWindow}h saved in window`
    },
    {
      label: v.replacedToolName ? v.replacedToolName : 'License Saved',
      amount: disp,
      kind: 'gain',
      formatted: disp > 0 ? `+${fmtMoney(disp, cur)}` : fmtMoney(0, cur),
      detail:
        v.licenseDisplacementFormula ||
        (v.replacedToolMonthlyPerSeat != null ? `${v.licensedActiveUsers} active licensed seats` : 'Not configured')
    },
    {
      label: 'AI Spend',
      amount: -spend,
      kind: 'loss',
      formatted: spend > 0 ? `-${fmtCurrency(spend, cur)}` : fmtCurrency(0, cur),
      detail: `${fmtUsd(c.totalSpendUsd)} USD at ${fxCaption(cur, v.fxRateUsed)}`
    },
    {
      label: 'Net Value',
      amount: net,
      kind: 'total',
      formatted: net >= 0 ? fmtMoney(net, cur) : `-${fmtMoney(Math.abs(net), cur)}`,
      detail: v.roiMultiple != null ? `${v.roiMultiple}x ROI multiple` : 'Window net impact'
    }
  ]
  return bklitWaterfallChart(steps, { ariaLabel: `ExCom net business value waterfall bridge in ${cur}` })
}

function renderValueLedger(report: ImpactReport, isExcom: boolean, isViewer: boolean): string {
  const v = report.value
  const c = report.cost
  const cur = v.currency
  const toolLabel = v.replacedToolName
    ? `${v.replacedToolName} license displacement`
    : 'Replaced tool license displacement'
  const toolSub =
    v.licenseDisplacementFormula ||
    (v.replacedToolMonthlyPerSeat != null
      ? `${v.licensedActiveUsers} active licensed seats x ${fmtMoney(v.replacedToolMonthlyPerSeat, cur)}/mo`
      : 'Configure benchmark in Value Assumptions (e.g. Demodesk 39/mo)')
  const prodSub =
    v.hourlyRate != null
      ? `${v.hoursSavedWindow}h saved x ${fmtMoney(v.hourlyRate, cur)}/h (${report.usage.recapsWindow} recaps)`
      : `${v.hoursSavedWindow}h saved; set hourly rate to monetize`

  const settingsForm =
    isExcom || isViewer
      ? ''
      : `<details class="imp-assumptions" data-impact-assumptions>
        <summary>Adjust currency &amp; assumptions (saved to Operator Settings)</summary>
        <form class="imp-assumptions-form" data-impact-value-form autocomplete="off">
          <label>Reporting currency
            <select name="currency" data-impact-currency-select>
              ${(['EUR', 'USD', 'GBP', 'CHF', 'CAD'] as const)
                .map((code) => `<option value="${code}"${cur === code ? ' selected' : ''}>${code}</option>`)
                .join('')}
            </select>
          </label>
          <label>USD to currency FX rate
            <input name="usdToCurrencyRate" type="number" min="0.01" max="1000" step="0.01" value="${esc(String(v.fxRateUsed))}">
          </label>
          <label>Blended hourly rate (${esc(cur)})
            <input name="hourlyRate" type="number" min="0" max="10000" step="1" placeholder="e.g. 95" value="${v.hourlyRate != null ? esc(String(v.hourlyRate)) : ''}">
          </label>
          <label>Replaced tool name
            <input name="replacedToolName" type="text" maxlength="60" placeholder="e.g. Demodesk" value="${v.replacedToolName ? esc(v.replacedToolName) : ''}">
          </label>
          <label>Replaced tool / seat / month (${esc(cur)})
            <input name="replacedToolMonthlyPerSeat" type="number" min="0" max="5000" step="1" placeholder="e.g. 39" value="${v.replacedToolMonthlyPerSeat != null ? esc(String(v.replacedToolMonthlyPerSeat)) : ''}">
          </label>
          <div class="imp-assumptions-actions">
            <button class="primary" type="submit">Save assumptions</button>
            <a class="tool" href="#settings">Open full Settings</a>
          </div>
        </form>
      </details>`

  return `${renderValueWaterfall(report)}
  <div class="imp-ledger" data-impact-ledger>
    <div class="imp-ledger-row">
      <div><b>Meeting write-up hours saved (${esc(winTag(report.windowDays))})</b><span class="imp-subcell">${esc(prodSub)}</span></div>
      <div class="imp-ledger-val"><b>${v.hoursSavedWindow}h</b><span class="imp-subcell">${v.annualizedHoursSaved}h / yr run-rate</span></div>
    </div>
    <div class="imp-ledger-row">
      <div><b>Productivity value (${esc(winTag(report.windowDays))})</b><span class="imp-subcell">Conservative recap formula: 20% of duration, 5 to 30 min cap</span></div>
      <div class="imp-ledger-val"><b>${esc(fmtMoney(v.productivityValueWindow, cur))}</b><span class="imp-subcell">${v.annualizedProductivityValue != null ? `${esc(fmtMoney(v.annualizedProductivityValue, cur))} / yr` : 'rate not set'}</span></div>
    </div>
    <div class="imp-ledger-row">
      <div><b>${esc(toolLabel)}</b><span class="imp-subcell">${esc(toolSub)}</span></div>
      <div class="imp-ledger-val"><b>${esc(fmtMoney(v.licenseDisplacementWindow, cur))}</b><span class="imp-subcell">${v.annualizedLicenseDisplacement != null ? `${esc(fmtMoney(v.annualizedLicenseDisplacement, cur))} / yr` : 'benchmark not set'}</span></div>
    </div>
    <div class="imp-ledger-row">
      <div><b>Less estimated AI spend (${esc(winTag(report.windowDays))})</b><span class="imp-subcell">${esc(fxCaption(cur, c.fxRateUsed))} · Metered on ${c.asksWithTokens} of ${report.usage.messagesWindow} msgs (${esc(fmtPct(c.meteringCoveragePct))})</span></div>
      <div class="imp-ledger-val"><b>${esc(fmtCurrency(c.spendInCurrency, cur))}</b><span class="imp-subcell">${esc(fmtUsd(c.totalSpendUsd))} USD${c.cacheSavedInCurrency != null ? ` · ${esc(fmtCurrency(c.cacheSavedInCurrency, cur))} saved via cache` : ''}</span></div>
    </div>
    <div class="imp-ledger-row total">
      <div><b>Net value &amp; ROI multiple (${esc(cur)})</b><span class="imp-subcell">Strictly derived from configured rates and live fleet telemetry</span></div>
      <div class="imp-ledger-val"><b>${esc(fmtMoney(v.netValueWindow, cur))}</b><span class="imp-subcell">${v.roiMultiple != null ? `${v.roiMultiple}x ROI multiple` : 'set rate + spend to compute ROI'}</span></div>
    </div>
  </div>
  ${settingsForm}`
}

function renderProviderTable(rows: ImpactProviderRow[], currency: string): string {
  if (!rows.length) {
    return '<div class="empty">No messages metered in this window yet.</div>'
  }
  const body = rows
    .map(
      (r) => `<tr>
      <td><b>${esc(r.provider)}</b><span class="imp-subcell">${esc(r.model)}</span></td>
      <td>${r.funded ? '<span class="pill up">Funded cloud</span>' : '<span class="pill">On-device / CLI</span>'}</td>
      <td class="num">${fmtInt(r.messages)}</td>
      <td class="num muted">${esc(fmtTokens(r.reportedTokens))}</td>
      <td class="num">${esc(fmtPct(r.cacheHitPct))}</td>
      <td class="num"><b>${esc(fmtCurrency(r.spendInCurrency, currency))}</b><span class="imp-subcell">${esc(fmtUsd(r.spendUsd))} USD</span></td>
      <td class="num muted">${esc(fmtCurrency(r.costPerMessageInCurrency, currency, 4))}</td>
      <td class="num imp-ok-txt">${r.cacheSavedInCurrency != null ? esc(fmtCurrency(r.cacheSavedInCurrency, currency)) : NONE}</td>
    </tr>`
    )
    .join('')
  return `<div class="imp-table-wrap"><table data-impact-providers>
    <thead><tr>
      <th>Provider / Model</th>
      <th>Path</th>
      <th class="num">Msgs</th>
      <th class="num">Tokens</th>
      <th class="num">Cache hit</th>
      <th class="num">Est. spend (${esc(currency)})</th>
      <th class="num">Cost / msg</th>
      <th class="num">Cache saved</th>
    </tr></thead>
    <tbody>${body}</tbody>
  </table></div>`
}

function renderGroupTable(rows: ImpactGroupRow[], currency: string): string {
  if (!rows.length) {
    return '<div class="empty">No groups or active seats yet. Create groups on Fleet > Groups to slice ExCom value by BU.</div>'
  }
  const body = rows
    .map((g) => {
      return `<tr
        class="imp-clickable-row"
        data-impact-group="${esc(g.groupId)}"
        data-filter-bu="${esc(g.groupName)}"
        data-stage-provisioned="${g.provisioned}"
        data-stage-installed="${g.installed}"
        data-stage-activated="${g.activeUsers}"
        data-stage-habitual="${g.habitualUsers}"
        data-stage-champion="${g.champions}"
        data-sort-name="${esc(g.groupName.toLowerCase())}"
        data-sort-rag="${ragSortRank(g.rag)}"
        data-sort-active="${g.activeUsers}"
        data-sort-adoption="${g.adoptionPct ?? -1}"
        data-sort-habitual="${g.habitualPct ?? -1}"
        data-sort-dormant="${g.dormantLicensedSeats}"
        data-sort-hours="${g.hoursSaved}"
        data-sort-value="${g.monetizedValue}"
        data-sort-spend="${g.spendInCurrency ?? -1}"
        tabindex="0"
      >
        <td><b>${esc(g.groupName)}</b><span class="imp-subcell">${esc(g.tier)}</span><span class="imp-stage-bu-badge" data-bu-stage-badge hidden></span></td>
        <td>${ragPill(g.rag)}</td>
        <td class="num">${g.activeUsers} / ${g.provisioned}</td>
        <td class="num"><b>${esc(fmtPct(g.adoptionPct))}</b><span class="imp-subcell">${fmtDeltaPts(g.deltaAdoptionPts)}</span></td>
        <td class="num">${esc(fmtPct(g.habitualPct))}</td>
        <td class="num">${g.dormantLicensedSeats > 0 ? `<span class="imp-warn-num">${fmtInt(g.dormantLicensedSeats)}</span>` : '0'}</td>
        <td class="num">${g.hoursSaved}h</td>
        <td class="num"><b>${esc(fmtMoney(g.monetizedValue, currency))}</b></td>
        <td class="num muted">${esc(fmtCurrency(g.spendInCurrency, currency))}</td>
      </tr>`
    })
    .join('')
  return `<div class="imp-table-wrap"><table data-impact-groups>
    <thead><tr>
      <th><button type="button" class="imp-sort-th" data-sort-col="name">Group / BU</button></th>
      <th><button type="button" class="imp-sort-th" data-sort-col="rag">Status</button></th>
      <th class="num"><button type="button" class="imp-sort-th" data-sort-col="active">Active / Prov.</button></th>
      <th class="num"><button type="button" class="imp-sort-th" data-sort-col="adoption">Adoption</button></th>
      <th class="num"><button type="button" class="imp-sort-th" data-sort-col="habitual">Habitual</button></th>
      <th class="num"><button type="button" class="imp-sort-th" data-sort-col="dormant">Dormant</button></th>
      <th class="num"><button type="button" class="imp-sort-th" data-sort-col="hours">Saved</button></th>
      <th class="num"><button type="button" class="imp-sort-th" data-sort-col="value">Value (${esc(currency)})</button></th>
      <th class="num"><button type="button" class="imp-sort-th" data-sort-col="spend">Spend (${esc(currency)})</button></th>
    </tr></thead>
    <tbody data-impact-groups-tbody>${body}</tbody>
  </table></div>`
}

function renderLicenseWasteCard(report: ImpactReport, isExcom: boolean, isViewer: boolean): string {
  const lw = report.licenseWaste
  const cur = lw.currency
  const wasteAmount =
    lw.estimatedMonthlyWaste > 0
      ? `${fmtMoney(lw.estimatedMonthlyWaste, cur)} / mo`
      : report.value.replacedToolMonthlyPerSeat != null
        ? fmtMoney(0, cur)
        : 'Set tool cost in Settings'

  const byGroupHtml = lw.byGroup.length
    ? `<div class="imp-waste-groups">${lw.byGroup
        .map(
          (g) => `<button type="button" class="imp-q-chip is-clickable" data-filter-bu="${esc(g.group)}">
            <b>${esc(g.group)}</b> ${g.dormantCount} dormant${g.monthlyWaste > 0 ? ` · ${esc(fmtMoney(g.monthlyWaste, cur))}/mo` : ''}
          </button>`
        )
        .join('')}</div>`
    : '<p class="muted imp-small-note">No dormant licensed seats above the inactivity threshold.</p>'

  const reclaimBtn =
    isExcom || isViewer || lw.dormantLicensedSeats === 0
      ? ''
      : `<button type="button" class="danger imp-export-btn" data-reclaim-preview data-threshold-days="${lw.dormantThresholdDays}">Preview &amp; reclaim dormant seats</button>`

  return `<article class="card imp-waste-card" data-impact-waste>
    <div class="imp-card-head">
      <div>
        <p class="eyebrow mg-0">License Waste &amp; Reclamation${infoTip('License Waste', `Licensed seats with zero asks, recaps, or voice actions for more than ${lw.dormantThresholdDays} days. Preview runs a safe dry-run first before revoking anything.`)}</p>
        <p class="muted imp-small-note">Inactive for more than ${lw.dormantThresholdDays} days (threshold configurable in Settings).</p>
      </div>
      <div class="imp-waste-actions">
        <button type="button" class="tool imp-export-btn" data-export-nudge-csv>Export BU nudge list (CSV)</button>
        ${reclaimBtn}
      </div>
    </div>
    <div class="imp-waste-stats">
      <div class="imp-waste-stat">
        <small>Dormant licensed seats</small>
        <strong>${fmtInt(lw.dormantLicensedSeats)}</strong>
      </div>
      <div class="imp-waste-stat">
        <small>Estimated monthly waste</small>
        <strong>${esc(wasteAmount)}</strong>
      </div>
      <div class="imp-waste-stat">
        <small>Inactivity threshold</small>
        <strong>&gt; ${lw.dormantThresholdDays} days</strong>
      </div>
    </div>
    ${byGroupHtml}
    <div class="imp-reclaim-panel" data-reclaim-panel hidden></div>
  </article>`
}

function renderCountryTable(rows: ImpactCountryRow[], currency: string): string {
  if (!rows.length) {
    return '<div class="empty">No country locations yet. Heartbeats record region from sign-in automatically.</div>'
  }
  const body = rows
    .map(
      (c) => `<tr class="imp-clickable-row" data-filter-country="${esc(c.country)}" tabindex="0">
      <td><b>${esc(c.country)}</b></td>
      <td class="num">${c.activeUsers} / ${c.installed}</td>
      <td class="num">${esc(fmtPct(c.adoptionPct))}</td>
      <td class="num">${fmtInt(c.messages)}</td>
      <td class="num">${fmtInt(c.recaps)}</td>
      <td class="num">${c.hoursSaved}h</td>
      <td class="num">${esc(fmtCurrency(c.spendInCurrency, currency))}</td>
      <td class="num muted">${esc(fmtCurrency(c.costPerActiveUserInCurrency, currency))}</td>
    </tr>`
    )
    .join('')
  return `<div class="imp-table-wrap"><table data-impact-countries>
    <thead><tr><th>Country</th><th class="num">Active / Inst.</th><th class="num">Adoption</th><th class="num">Msgs</th><th class="num">Recaps</th><th class="num">Saved</th><th class="num">Spend (${esc(currency)})</th><th class="num">Per Active</th></tr></thead>
    <tbody>${body}</tbody>
  </table></div>`
}

function renderUsageDepth(report: ImpactReport): string {
  const modes = report.usage.modeMix
  const modeHtml = modes.length
    ? modes
        .map(
          (m) => `<div class="imp-mix-row">
            <span class="imp-mix-label">${esc(m.label)}</span>
            <div class="imp-mix-track">${percentBar(Math.max(4, m.sharePct), 'imp-mix-fill')}</div>
            <span class="imp-mix-val">${fmtInt(m.count)} (${m.sharePct}%)</span>
          </div>`
        )
        .join('')
    : '<div class="empty">No message mode telemetry in this window yet.</div>'

  const qBuckets = report.usage.questionTypes.bars.slice(0, 6)
  const qHtml = qBuckets.length
    ? `<div class="imp-chip-list">${qBuckets
        .map((b) => `<span class="imp-q-chip"><b>${esc(b.label)}</b> ${fmtInt(b.count)}</span>`)
        .join('')}</div>`
    : '<p class="muted imp-small-note">Question-type categories appear when seats send closed-taxonomy labels (never message text).</p>'

  const q = report.usage.quality
  return `<div class="imp-depth-grid">
      <div>
        <p class="imp-subhead">Workflow modes (counts only)</p>
        ${modeHtml}
      </div>
      <div>
        <p class="imp-subhead">Question-type taxonomy (no content)</p>
        ${qHtml}
        <p class="imp-subhead imp-mt12">Quality &amp; responsiveness</p>
        <div class="imp-qual-strip">
          <div><small>Answer success</small><b>${esc(fmtPct(q.answerSuccessPct))}</b></div>
          <div><small>Positive rating</small><b>${q.ratedCount ? `${fmtPct(q.positiveRatingPct)} (${q.ratedCount})` : 'not reported'}</b></div>
          <div><small>Response Speed${infoTip('Response Speed', 'Median time until the first words of an answer appear on screen (formerly TTFT).')}</small><b>${esc(fmtMs(q.medianTtftMs))}</b></div>
          <div><small>Total answer time</small><b>${esc(fmtMs(q.medianTotalMs))}</b></div>
        </div>
      </div>
    </div>`
}

function renderFleetVersions(fleet: ImpactFleetSummary): string {
  if (!fleet.versions.length) {
    return '<div class="empty">No deployed desktop seats reported yet.</div>'
  }
  const osChips = fleet.osMix
    .map((o) => {
      const lat = o.medianLatencyMs != null ? ` · ${fmtMs(o.medianLatencyMs)} med` : ''
      return `<span class="imp-q-chip" data-impact-os="${esc(o.os)}"><b>${esc(o.os)}</b> ${o.seats} seats · ${o.activeUsers} active · ${fmtInt(o.messages)} msgs${esc(lat)}</span>`
    })
    .join('')
  const rows = fleet.versions
    .map(
      (v) => `<tr>
      <td><b>${esc(v.version)}</b>${v.isLatest ? ' <span class="pill up">latest</span>' : ''}</td>
      <td class="muted">${esc(v.osList.join(', '))}</td>
      <td class="num">${fmtInt(v.seats)}</td>
      <td class="num">${fmtInt(v.activeUsers)}</td>
      <td class="num">${fmtInt(v.messages)}</td>
    </tr>`
    )
    .join('')
  const summaryLine = fleet.latestVersion
    ? `${fleet.totalInstalledSeats} installed seats across ${fleet.versions.length} versions · ${fleet.onLatestSeats} on ${fleet.latestVersion} · ${fleet.outdatedSeats} on older builds`
    : `${fleet.totalInstalledSeats} installed seats across ${fleet.versions.length} builds`
  return `<p class="muted imp-small-note">${esc(summaryLine)}</p>
    <div class="imp-chip-list imp-mt12">${osChips}</div>
    <div class="imp-table-wrap imp-mt12"><table data-impact-fleet>
      <thead><tr><th>App version</th><th>OS</th><th class="num">Seats</th><th class="num">Active</th><th class="num">Msgs</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>`
}

function renderRoster(users: ImpactUserRow[], now: number, windowDays: ImpactWindowDays, currency: string): string {
  const counts = {
    all: users.length,
    champion: users.filter((u) => u.stage === 'champion').length,
    habitual: users.filter((u) => u.stage === 'habitual').length,
    enable: users.filter((u) => u.stage === 'activated' || u.stage === 'installed').length,
    dormant: users.filter((u) => u.stage === 'dormant').length,
    invited: users.filter((u) => u.stage === 'invited').length
  }

  const rows = users.length
    ? users
        .map((u) => {
          const cohortGroup = u.stage === 'activated' || u.stage === 'installed' ? 'enable' : u.stage
          const searchBlob =
            `${u.displayName} ${u.email || ''} ${u.groupName} ${u.country || ''} ${u.stage} ${u.nextAction}`.toLowerCase()
          const verNote = u.appVersion ? `v${u.appVersion}` : 'pending install'
          const devNote = u.devices > 1 ? `${u.devices} devices · ${verNote}` : `${u.os || 'pending'} · ${verNote}`
          return `<tr
            data-roster-row
            data-stage="${esc(u.stage)}"
            data-cohort="${esc(cohortGroup)}"
            data-bu="${esc(u.groupName)}"
            data-country="${esc(u.country || '')}"
            data-q="${esc(searchBlob)}"
            data-msgs="${u.messagesWindow}"
            data-spend="${u.spendInCurrency ?? -1}"
            data-days="${u.activeDaysWindow}"
            data-last="${u.lastActiveTs ?? 0}"
          >
            <td><b>${esc(u.displayName)}</b><span class="imp-subcell">${esc(devNote)}</span></td>
            <td>${esc(u.groupName)}<span class="imp-subcell">${esc(u.tier)}</span></td>
            <td class="muted">${esc(u.country || NONE)}</td>
            <td><span class="${stageClass(u.stage)}">${esc(stageLabel(u.stage))}</span></td>
            <td class="num"><b>${fmtInt(u.messagesWindow)}</b><span class="imp-subcell">${fmtInt(u.messages7d)} in 7d</span></td>
            <td class="num">${u.activeDaysWindow}d</td>
            <td class="num">${fmtInt(u.recapsWindow)}</td>
            <td class="num">${fmtInt(u.crmSuccessWindow)}</td>
            <td class="num muted">${esc(fmtCurrency(u.spendInCurrency, currency))}</td>
            <td class="muted">${u.lastActiveTs ? esc(ago(u.lastActiveTs, now)) : 'never'}</td>
            <td class="imp-action-cell">${esc(u.nextAction)}</td>
          </tr>`
        })
        .join('')
    : ''

  return `<article class="card imp-roster-card" data-impact-roster>
    <div class="imp-card-head">
      <div>
        <p class="eyebrow">Change Management Roster (Zero Message Content)</p>
        <p class="muted imp-small-note">Individual adoption telemetry for targeted enablement. Hidden automatically in ExCom Mode and print output.</p>
      </div>
      <div class="imp-roster-controls">
        <label class="imp-print-opt"><input type="checkbox" data-print-include-roster> Include in print</label>
        <input class="search-bar imp-roster-search" type="search" data-roster-search placeholder="Filter user, group, country..." autocomplete="off">
        <select class="imp-sort-select" data-roster-sort aria-label="Sort roster">
          <option value="msgs">Sort: Messages (${esc(winTag(windowDays))})</option>
          <option value="days">Sort: Active days</option>
          <option value="spend">Sort: Est. spend (${esc(currency)})</option>
          <option value="last">Sort: Most recent</option>
        </select>
      </div>
    </div>
    <div class="imp-cohort-pills" data-roster-pills>
      <button type="button" class="imp-pill-btn on" data-roster-filter="all">All <span>${counts.all}</span></button>
      <button type="button" class="imp-pill-btn" data-roster-filter="champion">Champions <span>${counts.champion}</span></button>
      <button type="button" class="imp-pill-btn" data-roster-filter="habitual">Habitual <span>${counts.habitual}</span></button>
      <button type="button" class="imp-pill-btn" data-roster-filter="enable">Needs enablement <span>${counts.enable}</span></button>
      <button type="button" class="imp-pill-btn" data-roster-filter="dormant">At risk / Dormant <span>${counts.dormant}</span></button>
      <button type="button" class="imp-pill-btn" data-roster-filter="invited">Invited not installed <span>${counts.invited}</span></button>
    </div>
    ${
      rows
        ? `<div class="imp-table-wrap"><table data-roster-table>
            <thead><tr>
              <th>User</th><th>Group</th><th>Country</th><th>Stage</th>
              <th class="num">Messages</th><th class="num">Active days</th><th class="num">Recaps</th><th class="num">CRM</th>
              <th class="num">Est. spend (${esc(currency)})</th><th>Last active</th><th>Recommended enablement</th>
            </tr></thead>
            <tbody data-roster-tbody>${rows}</tbody>
          </table></div>`
        : '<div class="empty">No real seats or group members reported yet.</div>'
    }
  </article>`
}

/** Board-ready Markdown executive summary (zero em dashes, zero PII, zero message content). */
export function buildExcomMarkdownBrief(report: ImpactReport): string {
  const a = report.adoption
  const u = report.usage
  const c = report.cost
  const v = report.value
  const cur = v.currency
  const winTitle = report.windowDays === 'all' ? 'All-time fleet view' : `${report.windowDays}-day window`
  const lines = [
    `# Metis Executive Impact Brief (${winTitle})`,
    '',
    `**Verdict:** ${report.narrative?.verdict || report.summary.headline}`,
    ''
  ]
  if (report.narrative?.whatChanged?.length) {
    lines.push('## What changed this period')
    for (const item of report.narrative.whatChanged) lines.push(`- ${item}`)
    lines.push('')
  }
  lines.push(
    '## Key Metrics',
    `- **Deployed Fleet:** ${report.fleet.totalInstalledSeats} installed seats across ${report.fleet.versions.length} app versions${report.fleet.latestVersion ? ` (${report.fleet.onLatestSeats} on latest v${report.fleet.latestVersion})` : ''}`,
    `- **Active Adoption:** ${a.activeInWindow} of ${a.provisionedUsers} provisioned users active (${fmtPct(a.adoptionRatePct)}, target ${report.targets.adoptionPct}%) | ${a.seenInWindow} seen via heartbeat | DAU ${a.dau}, WAU ${a.wau}, MAU ${a.mau} | Stickiness ${fmtPct(a.dauMauStickinessPct)}`,
    `- **Change Management:** ${a.champions} champions, ${a.habitualUsers} habitual users (target ${report.targets.habitualPct}%), ${a.needsEnablement} needing enablement, ${a.atRiskDormant} at risk/dormant`,
    `- **License Waste:** ${report.licenseWaste.dormantLicensedSeats} dormant licensed seats (>${report.licenseWaste.dormantThresholdDays}d)${report.licenseWaste.estimatedMonthlyWaste > 0 ? ` | Est. ${fmtMoney(report.licenseWaste.estimatedMonthlyWaste, cur)}/mo` : ''}`,
    `- **Usage (Zero Content):** ${fmtInt(u.messagesWindow)} messages sent (${u.messagesPerActiveUser ?? 0} per active user), ${fmtInt(u.recapsWindow)} meeting recaps, ${fmtInt(u.crmSuccessWindow)} CRM pushes landed (${fmtPct(u.crmSuccessRatePct)} success)`,
    `- **AI Cost & Efficiency (${cur}, ${fxCaption(cur, c.fxRateUsed)}):** ${fmtCurrency(c.spendInCurrency, cur)} (${fmtUsd(c.totalSpendUsd)} USD) | ${fmtCurrency(c.costPerActiveUserInCurrency, cur)} / active user | Cache hit ${fmtPct(c.cacheHitPct)} | Zero-cost local ${fmtPct(c.cliZeroCostSharePct)} | Metering ${fmtPct(c.meteringCoveragePct)}`,
    `- **Business Value (${cur}):** ${v.hoursSavedWindow}h saved (${v.annualizedHoursSaved}h/yr)${v.netValueWindow != null ? ` | Net value ${fmtMoney(v.netValueWindow, cur)}` : ''}${v.roiMultiple != null ? ` | ${v.roiMultiple}x ROI` : ''}`
  )
  if (report.narrative?.actionsNeeded?.length) {
    lines.push('', '## Top actions and decisions needed')
    for (const act of report.narrative.actionsNeeded) {
      lines.push(`- **[${act.severity.toUpperCase()}] ${act.title}:** ${act.detail}`)
    }
  } else if (report.summary.topBottleneck) {
    lines.push(`- **Priority Enablement Action:** ${report.summary.topBottleneck}`)
  }
  lines.push('', '_Privacy: zero message content and zero individual PII appear in this executive brief._')
  return lines.join('\n')
}

export function renderImpactContent(report: ImpactReport, ctx: RenderCtx, opts: RenderImpactOpts = {}): string {
  const isViewer = opts.role === 'viewer'
  const isExcom = isViewer || report.privacyMode === 'excom-aggregated'
  const activeTab: ImpactTab = opts.activeTab ?? 'brief'
  const a = report.adoption
  const u = report.usage
  const c = report.cost
  const v = report.value
  const cur = v.currency
  const days = report.windowDays
  const winShort = winTag(days)
  const dailySpendSeries = u.daily.map((d) => d.spendInCurrency)

  const winBtns = ([7, 30, 90, 'all'] as const)
    .map(
      (d) =>
        `<button type="button" class="imp-seg-btn${days === d ? ' on' : ''}" data-impact-window="${d}" aria-pressed="${days === d ? 'true' : 'false'}">${d === 'all' ? 'All' : `${d}d`}</button>`
    )
    .join('')

  const modeToggle = isViewer
    ? `<span class="imp-viewer-pill" data-viewer-mode-lock>ExCom Read-Only View</span>`
    : `<div class="imp-seg" role="group" aria-label="View mode">
        <button type="button" class="imp-seg-btn${!isExcom ? ' on' : ''}" data-impact-mode="change" aria-pressed="${!isExcom ? 'true' : 'false'}">Change Management</button>
        <button type="button" class="imp-seg-btn${isExcom ? ' on' : ''}" data-impact-mode="excom" aria-pressed="${isExcom ? 'true' : 'false'}">ExCom Mode (No PII)</button>
      </div>`

  const exportRosterLink =
    isExcom || isViewer
      ? ''
      : `<a class="tool imp-export-btn" href="/v1/admin/export.csv?table=impact_users&days=${days}" download>Roster CSV</a>`

  const exitExcomBtn = isViewer
    ? ''
    : `<button type="button" class="imp-exit-excom" data-impact-exit-excom>Exit ExCom Mode</button>`

  const tabBar = `<div class="imp-tabs" role="tablist" aria-label="Impact sections" data-impact-tabs>
    <button type="button" role="tab" class="imp-tab-btn${activeTab === 'brief' ? ' on' : ''}" data-impact-tab="brief" aria-selected="${activeTab === 'brief' ? 'true' : 'false'}">Executive Brief</button>
    <button type="button" role="tab" class="imp-tab-btn${activeTab === 'adoption' ? ' on' : ''}" data-impact-tab="adoption" aria-selected="${activeTab === 'adoption' ? 'true' : 'false'}">Adoption &amp; Enablement</button>
    <button type="button" role="tab" class="imp-tab-btn${activeTab === 'economics' ? ' on' : ''}" data-impact-tab="economics" aria-selected="${activeTab === 'economics' ? 'true' : 'false'}">AI Unit Economics</button>
  </div>`

  return `
  <div class="imp-shell${isExcom ? ' excom-mode' : ''}" data-impact-root data-impact-privacy="${esc(isExcom ? 'excom-aggregated' : report.privacyMode)}" data-impact-days="${days}" data-impact-active-tab="${activeTab}" data-impact-role="${esc(opts.role ?? 'admin')}">
    ${exitExcomBtn}
    <div class="imp-print-header" aria-hidden="true">
      <div class="imp-print-brand">${mantuMarkSvg({ className: 'mantu-mark-svg', label: 'Mantu Group' })}<span>Mantu Group · Métis Executive Impact Brief</span></div>
      <div class="imp-print-meta">Window: ${esc(winShort)} · ${esc(fxCaption(cur, v.fxRateUsed))} · Generated ${esc(when(report.generatedAt))}</div>
    </div>

    ${pageHeader({
      title: isExcom ? 'Métis Executive Value & Adoption' : 'Impact & Change Management',
      subtitle: isExcom
        ? 'ExCom presentation view: aggregated adoption, usage depth, unit economics, and ROI with zero PII and zero message content.'
        : `Track active adoption, hours saved, ${cur} unit economics, license waste, and executive ROI.`
    })}

    <div class="imp-toolbar" data-impact-toolbar>
      <div class="imp-toolbar-left">
        <div class="imp-seg" role="group" aria-label="Time window">${winBtns}</div>
        ${modeToggle}
      </div>
      <div class="imp-toolbar-right">
        <a class="primary imp-export-btn imp-board-pack-btn" href="/v1/admin/export.xlsx?table=excom_pack&days=${days}" download data-board-pack-download>Download Board Pack (XLSX)</a>
        <button type="button" class="tool imp-export-btn" data-impact-copy-brief>Copy Exec Brief (Markdown)</button>
        <button type="button" class="tool imp-export-btn" data-impact-print>Print / Save PDF</button>
        <a class="tool imp-export-btn" href="/v1/admin/export.xlsx?table=impact_groups&days=${days}" download>Groups XLSX</a>
        <a class="tool imp-export-btn" href="/v1/admin/export.csv?table=impact_groups&days=${days}" download>Groups CSV</a>
        ${exportRosterLink}
      </div>
    </div>

    <div class="imp-filter-bar" data-impact-filters hidden aria-label="Active filters"></div>
    <div class="imp-stage-banner" data-impact-stage-banner hidden role="status" aria-live="polite"></div>

    ${tabBar}

    <div class="imp-pane" data-impact-pane="brief"${activeTab === 'brief' ? '' : ' hidden'}>
      ${renderNarrativeCard(report, isExcom, isViewer)}
      ${renderHeroKpis(report, isViewer)}
      ${renderTargetsBar(report, isViewer)}

      <div class="imp-pair">
        <article class="card" data-impact-funnel>
          <p class="eyebrow">5-Stage Adoption Funnel${infoTip('Adoption Funnel', 'Progression from provisioned seats to installed, activated, habitual, and champion users. Click any stage to filter.')}</p>
          ${renderFunnel(a.funnel, report.summary.topBottleneck)}
        </article>
        <article class="card" data-impact-trend>
          <div class="imp-card-head">
            <p class="eyebrow">Daily Messages &amp; Active Users (${esc(winShort)})${infoTip('Dual-Axis Trend', 'Left axis tracks daily message volume (bars); right axis tracks daily active users (line).')}</p>
            <div class="imp-legend">
              <span><i class="imp-leg-bar"></i>Messages (left)</span>
              <span><i class="imp-leg-line"></i>Active users (right)</span>
            </div>
          </div>
          ${renderDualActivityChart(u.daily, days)}
          <div class="imp-trend-stats">
            <span>Active days in window: <b>${u.daily.filter((d) => d.activeUsers > 0).length} / ${u.daily.length}</b></span>
            <span>Avg session: <b>${u.avgSessionMin != null ? `${u.avgSessionMin} min` : 'not reported'}</b></span>
            <span>7d messages: <b>${fmtInt(u.messages7d)}</b></span>
          </div>
        </article>
      </div>

      <div class="imp-pair">
        <article class="card">
          <p class="eyebrow">Value Waterfall &amp; ROI Ledger (${esc(cur)})${infoTip('Value Waterfall', `Bridges productivity savings and replaced tool value against converted AI spend (${fxCaption(cur, v.fxRateUsed)}).`)}</p>
          ${renderValueLedger(report, isExcom, isViewer)}
        </article>
        <article class="card">
          <div class="imp-card-head">
            <p class="eyebrow mg-0">BU / Group RAG Scorecard${infoTip('BU RAG Scorecard', 'Click any column header to sort, or click any Business Unit row to filter the dashboard to that BU.')}</p>
            <span class="muted imp-small-note mg-0">Click a row to filter · Click headers to sort</span>
          </div>
          ${renderGroupTable(report.groups, cur)}
        </article>
      </div>
    </div>

    <div class="imp-pane" data-impact-pane="adoption"${activeTab === 'adoption' ? '' : ' hidden'}>
      ${renderLicenseWasteCard(report, isExcom, isViewer)}

      <div class="imp-pair">
        <article class="card" data-impact-rings>
          <p class="eyebrow">Adoption Health Rings</p>
          ${renderAdoptionRings(report)}
        </article>
        <article class="card">
          <p class="eyebrow">Weekly Retention Cohorts${infoTip('Retention Cohorts', 'Percentage of users installed in a given week (Week 0) who stayed active in Week +1 through Week +4.')}</p>
          <p class="muted imp-small-note">Share of users installed in a given week who remained active in subsequent weeks.</p>
          ${renderCohorts(a.cohorts)}
        </article>
      </div>

      <div class="imp-pair">
        <article class="card">
          <p class="eyebrow">Usage Depth &amp; Workflow Mix (Zero Content)</p>
          ${renderUsageDepth(report)}
        </article>
        <article class="card" data-impact-geo-map>
          <p class="eyebrow">Geographic Footprint &amp; User Map${infoTip('Geographic Footprint', 'Aggregated from sign-in location (never GPS or IP stored). Click a country to cross-filter.')}</p>
          <div class="imp-map-wrap">
            ${choroplethMini(
              report.countries
                .filter((c) => c.country !== 'Unknown')
                .map((c) => ({ iso: c.country, devices: c.installed })),
              'imp-choro',
              (report.mapDots || []).map((d) => ({
                lat: d.lat,
                lon: d.lon,
                city: d.city,
                country: d.country,
                count: d.count
              }))
            )}
          </div>
          ${renderCountryTable(report.countries, cur)}
        </article>
      </div>

      <article class="card">
        <p class="eyebrow">Deployed Apps &amp; Fleet Version Coverage</p>
        ${renderFleetVersions(report.fleet)}
      </article>

      ${isExcom ? '' : renderRoster(report.users, ctx.now, days, cur)}
    </div>

    <div class="imp-pane" data-impact-pane="economics"${activeTab === 'economics' ? '' : ' hidden'}>
      ${renderDataCoverageBanner(report)}

      <article class="card" data-impact-gauge>
        <p class="eyebrow">AI Efficiency &amp; Metering Gauges${infoTip('Fixed-Metric Gauges', 'Three distinct efficiency metrics shown side-by-side: Prompt Cache Hit %, Zero-Cost On-Device / CLI Share %, and Token Metering Coverage %.')}</p>
        ${renderFixedEfficiencyGauges(report)}
      </article>

      <div class="imp-pair">
        <article class="card">
          <p class="eyebrow">Unit Economics by Provider &amp; Model (${esc(cur)})</p>
          <p class="muted imp-small-note">${esc(fxCaption(cur, c.fxRateUsed))} · Metered spend shown in ${esc(cur)} with original USD reference.</p>
          ${renderProviderTable(c.byProvider, cur)}
        </article>
        <article class="card">
          <div class="imp-card-head">
            <p class="eyebrow mg-0">Daily AI Spend Trend (${esc(cur)})</p>
            ${fmtDelta(c.spendDeltaPct)}
          </div>
          <div class="imp-spend-hero">
            <strong>${esc(fmtCurrency(c.spendInCurrency, cur))}</strong>
            <span class="muted">${esc(fmtUsd(c.totalSpendUsd))} USD · ${esc(fmtCurrency(c.costPerActiveUserInCurrency, cur))} / active user · ${esc(fmtCurrency(c.costPerMessageInCurrency, cur, 4))} / msg</span>
          </div>
          ${bklitSparkline(dailySpendSeries, { id: `s-${days}`, unitLabel: cur, labels: u.daily.map((d) => d.label) })}
          <div class="imp-trend-stats">
            <span>Tokens reported: <b>${esc(fmtTokens(c.totalTokensReported))}</b></span>
            <span>Metered asks: <b>${fmtInt(c.asksWithTokens)} / ${fmtInt(u.messagesWindow)}</b></span>
            <span>Cache saved: <b>${c.cacheSavedInCurrency != null ? esc(fmtCurrency(c.cacheSavedInCurrency, cur)) : 'not reported'}</b></span>
          </div>
        </article>
      </div>
    </div>
  </div>`
}

export function renderImpact(data: DashboardPayload, ctx: RenderCtx): string {
  return renderImpactContent(data.impact, ctx, { role: data.role })
}
