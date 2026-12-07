/**
 * ExCom Value, Cost & Change Management dashboard renderer (`#impact`).
 *
 * Shared between Worker SSR and the browser SPA client. Zero inline `style=` attributes, zero
 * em dashes, zero message content, and zero individual PII when `privacyMode === 'excom-aggregated'`.
 */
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
  ImpactWindowDays
} from '../../impact'
import { esc, mantuMarkSvg, pageHeader, relativeTime as ago, type RenderCtx } from '../index'
import { percentBar } from './_shared'

const NONE = '-'

function fmtInt(n: number): string {
  return Math.round(n).toLocaleString('en-US')
}

function fmtUsd(n: number | null, decimals = 2): string {
  if (n == null) return 'not reported'
  if (n > 0 && n < Math.pow(10, -decimals)) return `<$${Math.pow(10, -decimals).toFixed(decimals)}`
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`
}

function fmtMoney(n: number | null, currency: string): string {
  if (n == null) return 'set in Settings'
  const sym =
    currency === 'EUR'
      ? '€'
      : currency === 'GBP'
        ? '£'
        : currency === 'CAD'
          ? 'C$'
          : currency === 'CHF'
            ? 'CHF '
            : '$'
  return `${sym}${n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`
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
  switch (stage) {
    case 'champion':
      return 'imp-stage champion'
    case 'habitual':
      return 'imp-stage habitual'
    case 'activated':
      return 'imp-stage activated'
    case 'installed':
      return 'imp-stage installed'
    case 'dormant':
      return 'imp-stage dormant'
    case 'invited':
      return 'imp-stage invited'
  }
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
      barLabel: 'msgs',
      lineLabel: 'active users',
      ariaLabel: 'Daily messages and active users'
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
    ['W0', 'W+1', 'W+2', 'W+3', 'W+4']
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
        detail: `${a.activeInWindow} active in window`,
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

function renderEfficiencyGauge(report: ImpactReport): string {
  const c = report.cost
  const primaryPct = c.cacheHitPct ?? c.cliZeroCostSharePct ?? c.meteringCoveragePct
  const label =
    c.cacheHitPct != null
      ? 'Prompt Cache Hit'
      : c.cliZeroCostSharePct != null
        ? 'Zero-Cost Local Share'
        : 'Token Metering'
  const sub =
    c.cacheSavedUsd != null
      ? `Saved ${fmtUsd(c.cacheSavedUsd)} · ${fmtTokens(c.totalTokensReported)} tok`
      : `${c.asksWithTokens}/${report.usage.messagesWindow} metered msgs`
  return bklitGaugeChart(primaryPct, {
    label,
    subLabel: sub,
    ariaLabel: 'AI cache and cost efficiency gauge'
  })
}

function renderValueWaterfall(report: ImpactReport): string {
  const v = report.value
  const c = report.cost
  const cur = v.currency
  const prod = v.productivityValueWindow ?? 0
  const disp = v.licenseDisplacementWindow ?? 0
  const spend = c.totalSpendUsd ?? 0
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
      detail: v.replacedToolMonthlyPerSeat != null ? `${report.adoption.licensedUsers} seats benchmarked` : 'Not configured'
    },
    {
      label: 'AI Spend',
      amount: -spend,
      kind: 'loss',
      formatted: spend > 0 ? `-${fmtUsd(spend)}` : '$0.00',
      detail: `${c.asksWithTokens} metered requests`
    },
    {
      label: 'Net Value',
      amount: net,
      kind: 'total',
      formatted: net >= 0 ? fmtMoney(net, cur) : `-${fmtMoney(Math.abs(net), cur)}`,
      detail: v.roiMultiple != null ? `${v.roiMultiple}x ROI multiple` : 'Window net impact'
    }
  ]
  return bklitWaterfallChart(steps, { ariaLabel: 'ExCom net business value waterfall bridge' })
}

function renderProviderTable(rows: ImpactProviderRow[]): string {
  if (!rows.length) {
    return '<div class="empty">No messages metered in this window yet.</div>'
  }
  const body = rows
    .map(
      (r) => `<tr>
      <td><b>${esc(r.provider)}</b><span class="imp-subcell">${esc(r.model)}</span></td>
      <td>${r.funded ? '<span class="pill up">funded</span>' : '<span class="pill">local/cli</span>'}</td>
      <td class="num">${fmtInt(r.messages)}</td>
      <td class="num muted">${esc(fmtTokens(r.reportedTokens))}</td>
      <td class="num">${esc(fmtPct(r.cacheHitPct))}</td>
      <td class="num"><b>${esc(fmtUsd(r.spendUsd))}</b></td>
      <td class="num muted">${esc(fmtUsd(r.costPerMessageUsd, 4))}</td>
      <td class="num imp-ok-txt">${r.cacheSavedUsd != null ? esc(fmtUsd(r.cacheSavedUsd)) : NONE}</td>
    </tr>`
    )
    .join('')
  return `<div class="imp-table-wrap"><table data-impact-providers>
    <thead><tr><th>Provider / Model</th><th>Path</th><th class="num">Msgs</th><th class="num">Tokens</th><th class="num">Cache hit</th><th class="num">Est. spend</th><th class="num">$/msg</th><th class="num">Cache saved</th></tr></thead>
    <tbody>${body}</tbody>
  </table></div>`
}

function renderGroupTable(rows: ImpactGroupRow[]): string {
  if (!rows.length) {
    return '<div class="empty">No groups or active seats yet. Create groups on Fleet > Groups to slice ExCom value by BU.</div>'
  }
  const maxMsgs = Math.max(1, ...rows.map((r) => r.messages))
  const body = rows
    .map((g) => {
      const barPct = g.messages > 0 ? Math.max(6, Math.round((g.messages / maxMsgs) * 100)) : 0
      return `<tr data-impact-group="${esc(g.groupId)}">
        <td><b>${esc(g.groupName)}</b><span class="imp-subcell">${esc(g.tier)}</span></td>
        <td class="num">${g.activeUsers} / ${g.provisioned}</td>
        <td class="num">${esc(fmtPct(g.adoptionPct))}</td>
        <td class="num">${esc(fmtPct(g.habitualPct))}</td>
        <td class="num imp-bar-cell">${percentBar(barPct, 'imp-inline-bar')}<span>${fmtInt(g.messages)}</span></td>
        <td class="num">${fmtInt(g.recaps)}</td>
        <td class="num">${fmtInt(g.crmLanded)}</td>
        <td class="num">${g.hoursSaved}h</td>
        <td class="num">${esc(fmtUsd(g.spendUsd))}</td>
        <td class="num muted">${esc(fmtUsd(g.costPerActiveUserUsd))}</td>
      </tr>`
    })
    .join('')
  return `<div class="imp-table-wrap"><table data-impact-groups>
    <thead><tr><th>Group / BU</th><th class="num">Active / Prov.</th><th class="num">Adoption</th><th class="num">Habitual</th><th class="num">Msgs</th><th class="num">Recaps</th><th class="num">CRM</th><th class="num">Saved</th><th class="num">Spend</th><th class="num">$/Active</th></tr></thead>
    <tbody>${body}</tbody>
  </table></div>`
}

function renderCountryTable(rows: ImpactCountryRow[]): string {
  if (!rows.length) {
    return '<div class="empty">No country geo yet. Heartbeats populate country from Cloudflare request.cf.</div>'
  }
  const body = rows
    .map(
      (c) => `<tr>
      <td><b>${esc(c.country)}</b></td>
      <td class="num">${c.activeUsers} / ${c.installed}</td>
      <td class="num">${esc(fmtPct(c.adoptionPct))}</td>
      <td class="num">${fmtInt(c.messages)}</td>
      <td class="num">${fmtInt(c.recaps)}</td>
      <td class="num">${c.hoursSaved}h</td>
      <td class="num">${esc(fmtUsd(c.spendUsd))}</td>
      <td class="num muted">${esc(fmtUsd(c.costPerActiveUserUsd))}</td>
    </tr>`
    )
    .join('')
  return `<div class="imp-table-wrap"><table data-impact-countries>
    <thead><tr><th>Country</th><th class="num">Active / Inst.</th><th class="num">Adoption</th><th class="num">Msgs</th><th class="num">Recaps</th><th class="num">Saved</th><th class="num">Spend</th><th class="num">$/Active</th></tr></thead>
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
        <p class="imp-subhead imp-mt12">Quality & responsiveness</p>
        <div class="imp-qual-strip">
          <div><small>Answer success</small><b>${esc(fmtPct(q.answerSuccessPct))}</b></div>
          <div><small>Positive rating</small><b>${q.ratedCount ? `${fmtPct(q.positiveRatingPct)} (${q.ratedCount})` : 'not reported'}</b></div>
          <div><small>Median TTFT</small><b>${esc(fmtMs(q.medianTtftMs))}</b></div>
          <div><small>Median total</small><b>${esc(fmtMs(q.medianTotalMs))}</b></div>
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

function renderValueLedger(report: ImpactReport, isExcom: boolean): string {
  const v = report.value
  const c = report.cost
  const cur = v.currency
  const toolLabel = v.replacedToolName ? `${v.replacedToolName} license displacement` : 'Replaced tool license displacement'
  const toolSub =
    v.replacedToolMonthlyPerSeat != null
      ? `${report.adoption.licensedUsers} licensed seats x ${fmtMoney(v.replacedToolMonthlyPerSeat, cur)}/mo`
      : 'Configure benchmark in Value Assumptions (e.g. Demodesk 39/mo)'
  const prodSub =
    v.hourlyRate != null
      ? `${v.hoursSavedWindow}h saved x ${fmtMoney(v.hourlyRate, cur)}/h (${report.usage.recapsWindow} recaps)`
      : `${v.hoursSavedWindow}h saved; set hourly rate to monetize`

  const settingsForm = isExcom
    ? ''
    : `<details class="imp-assumptions" data-impact-assumptions>
        <summary>Configure ExCom value assumptions (saved to Operator Settings)</summary>
        <form class="imp-assumptions-form" data-impact-value-form autocomplete="off">
          <label>Currency
            <select name="currency">
              ${(['EUR', 'USD', 'CAD', 'GBP', 'CHF'] as const)
                .map((code) => `<option value="${code}"${cur === code ? ' selected' : ''}>${code}</option>`)
                .join('')}
            </select>
          </label>
          <label>Blended hourly rate
            <input name="hourlyRate" type="number" min="0" max="10000" step="1" placeholder="e.g. 95" value="${v.hourlyRate != null ? esc(String(v.hourlyRate)) : ''}">
          </label>
          <label>Replaced tool name
            <input name="replacedToolName" type="text" maxlength="60" placeholder="e.g. Demodesk" value="${v.replacedToolName ? esc(v.replacedToolName) : ''}">
          </label>
          <label>Replaced tool / seat / month
            <input name="replacedToolMonthlyPerSeat" type="number" min="0" max="5000" step="1" placeholder="e.g. 39" value="${v.replacedToolMonthlyPerSeat != null ? esc(String(v.replacedToolMonthlyPerSeat)) : ''}">
          </label>
          <button class="primary" type="submit">Save assumptions</button>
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
      <div><b>Less estimated AI spend (${esc(winTag(report.windowDays))})</b><span class="imp-subcell">Metered on ${c.asksWithTokens} of ${report.usage.messagesWindow} msgs (${esc(fmtPct(c.meteringCoveragePct))})</span></div>
      <div class="imp-ledger-val"><b>${esc(fmtUsd(c.totalSpendUsd))}</b><span class="imp-subcell">${c.cacheSavedUsd != null ? `${esc(fmtUsd(c.cacheSavedUsd))} saved via cache` : 'cache savings not reported'}</span></div>
    </div>
    <div class="imp-ledger-row total">
      <div><b>Estimated total value & ROI multiple</b><span class="imp-subcell">Strictly derived from configured rates and real D1 telemetry</span></div>
      <div class="imp-ledger-val"><b>${esc(fmtMoney(v.totalValueWindow, cur))}</b><span class="imp-subcell">${v.roiMultiple != null ? `${v.roiMultiple}x ROI multiple` : 'set rate + spend to compute ROI'}</span></div>
    </div>
  </div>
  ${settingsForm}`
}

function winTag(days: ImpactWindowDays): string {
  return days === 'all' ? 'all time' : `${days}d`
}

function renderRoster(users: ImpactUserRow[], now: number, windowDays: ImpactWindowDays): string {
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
          const cohortGroup =
            u.stage === 'activated' || u.stage === 'installed' ? 'enable' : u.stage
          const searchBlob = `${u.displayName} ${u.email || ''} ${u.groupName} ${u.country || ''} ${u.stage} ${u.nextAction}`.toLowerCase()
          const verNote = u.appVersion ? `v${u.appVersion}` : 'pending install'
          const devNote = u.devices > 1 ? `${u.devices} devices · ${verNote}` : `${u.os || 'pending'} · ${verNote}`
          return `<tr
            data-roster-row
            data-stage="${esc(u.stage)}"
            data-cohort="${esc(cohortGroup)}"
            data-q="${esc(searchBlob)}"
            data-msgs="${u.messagesWindow}"
            data-spend="${u.spendUsd ?? -1}"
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
            <td class="num muted">${esc(fmtUsd(u.spendUsd))}</td>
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
        <p class="muted imp-small-note">Individual adoption telemetry for targeted enablement. Hidden automatically in ExCom Mode.</p>
      </div>
      <div class="imp-roster-controls">
        <input class="search-bar imp-roster-search" type="search" data-roster-search placeholder="Filter user, group, country..." autocomplete="off">
        <select class="imp-sort-select" data-roster-sort aria-label="Sort roster">
          <option value="msgs">Sort: Messages (${esc(winTag(windowDays))})</option>
          <option value="days">Sort: Active days</option>
          <option value="spend">Sort: Est. spend</option>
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
              <th class="num">Est. spend</th><th>Last active</th><th>Recommended enablement</th>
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
  const winTitle = report.windowDays === 'all' ? 'All-time fleet view' : `${report.windowDays}-day window`
  const lines = [
    `# Metis Executive Impact Brief (${winTitle})`,
    '',
    `- **Deployed Fleet:** ${report.fleet.totalInstalledSeats} installed seats across ${report.fleet.versions.length} app versions${report.fleet.latestVersion ? ` (${report.fleet.onLatestSeats} on latest v${report.fleet.latestVersion})` : ''}`,
    `- **Adoption:** ${a.activeInWindow} of ${a.provisionedUsers} provisioned users active (${fmtPct(a.adoptionRatePct)}) | DAU ${a.dau}, WAU ${a.wau}, MAU ${a.mau} | Stickiness DAU/MAU ${fmtPct(a.dauMauStickinessPct)}`,
    `- **Change Management:** ${a.champions} champions, ${a.habitualUsers} habitual users, ${a.needsEnablement} needing enablement, ${a.atRiskDormant} at risk/dormant`,
    `- **Usage (Zero Content):** ${fmtInt(u.messagesWindow)} messages sent (${u.messagesPerActiveUser ?? 0} per active user), ${fmtInt(u.recapsWindow)} meeting recaps, ${fmtInt(u.crmSuccessWindow)} CRM pushes landed (${fmtPct(u.crmSuccessRatePct)} success)`,
    `- **AI Cost & Efficiency:** ${fmtUsd(c.totalSpendUsd)} est. spend | ${fmtUsd(c.costPerActiveUserUsd)} / active user | ${fmtUsd(c.costPerMessageUsd, 4)} / message | Cache hit ${fmtPct(c.cacheHitPct)} (${c.cacheSavedUsd != null ? fmtUsd(c.cacheSavedUsd) : 'n/a'} saved)`,
    `- **Business Value:** ${v.hoursSavedWindow}h saved (${v.annualizedHoursSaved}h annualized)${v.totalValueWindow != null ? ` | Est. value ${fmtMoney(v.totalValueWindow, v.currency)} (${v.annualizedTotalValue != null ? fmtMoney(v.annualizedTotalValue, v.currency) : 'n/a'}/yr)` : ''}${v.roiMultiple != null ? ` | ${v.roiMultiple}x ROI` : ''}`
  ]
  if (report.summary.topBottleneck) {
    lines.push(`- **Priority Enablement Action:** ${report.summary.topBottleneck}`)
  }
  lines.push('', '_Privacy: zero message content is collected, stored, or shown in this report._')
  return lines.join('\n')
}

export function renderImpactContent(report: ImpactReport, ctx: RenderCtx): string {
  const isExcom = report.privacyMode === 'excom-aggregated'
  const a = report.adoption
  const u = report.usage
  const c = report.cost
  const v = report.value
  const days = report.windowDays

  const dailyUsersSeries = u.daily.map((d) => d.activeUsers)
  const dailyMsgSeries = u.daily.map((d) => d.messages)
  const dailyRecapSeries = u.daily.map((d) => d.recaps)
  const dailySpendSeries = u.daily.map((d) => d.spendUsd)

  const winBtns = ([7, 30, 90, 'all'] as const)
    .map(
      (d) =>
        `<button type="button" class="imp-seg-btn${days === d ? ' on' : ''}" data-impact-window="${d}" aria-pressed="${days === d ? 'true' : 'false'}">${d === 'all' ? 'All' : `${d}d`}</button>`
    )
    .join('')

  const exportRosterLink = isExcom
    ? ''
    : `<a class="tool imp-export-btn" href="/v1/admin/export.csv?table=impact_users&days=${days}" download>Roster CSV</a>`

  const heroValueMain =
    v.totalValueWindow != null
      ? fmtMoney(v.totalValueWindow, v.currency)
      : `${v.hoursSavedWindow}h`
  const heroValueSub =
    v.roiMultiple != null
      ? `${v.roiMultiple}x ROI · ${v.hoursSavedWindow}h saved (${v.annualizedHoursSaved}h/yr)`
      : `${v.hoursSavedWindow}h saved · ${v.annualizedHoursSaved}h/yr run-rate`
  const winDisplay = days === 'all' ? 'All time' : `last ${days} days`
  const winShort = winTag(days)

  return `
  <div class="imp-shell${isExcom ? ' excom-mode' : ''}" data-impact-root data-impact-privacy="${esc(report.privacyMode)}" data-impact-days="${days}">
    ${pageHeader({
      title: isExcom ? 'Métis Executive Value & Adoption' : 'Impact & Change Management',
      subtitle: isExcom
        ? 'ExCom presentation view: aggregated adoption, usage depth, unit economics, and ROI with zero PII and zero message content.'
        : 'Track active users, message volume (never content), AI unit cost, adoption cohorts, and ExCom business value.'
    })}

    <div class="imp-toolbar" data-impact-toolbar>
      <div class="imp-toolbar-left">
        <div class="imp-seg" role="group" aria-label="Time window">${winBtns}</div>
        <div class="imp-seg" role="group" aria-label="View mode">
          <button type="button" class="imp-seg-btn${!isExcom ? ' on' : ''}" data-impact-mode="change" aria-pressed="${!isExcom ? 'true' : 'false'}">Change Management</button>
          <button type="button" class="imp-seg-btn${isExcom ? ' on' : ''}" data-impact-mode="excom" aria-pressed="${isExcom ? 'true' : 'false'}">ExCom Mode (No PII)</button>
        </div>
      </div>
      <div class="imp-toolbar-right">
        <button type="button" class="tool imp-export-btn" data-impact-copy-brief>Copy ExCom Brief</button>
        <button type="button" class="tool imp-export-btn" data-impact-print>Print / PDF</button>
        <a class="tool imp-export-btn" href="/v1/admin/export.xlsx?table=impact_groups&days=${days}" download>Groups XLSX</a>
        <a class="tool imp-export-btn" href="/v1/admin/export.csv?table=impact_groups&days=${days}" download>Groups CSV</a>
        ${exportRosterLink}
      </div>
    </div>

    <article class="card imp-hero-banner" data-impact-banner>
      <div class="imp-hero-watermark-wrap" aria-hidden="true">${mantuMarkSvg({ className: 'imp-hero-watermark', tone: 'watermark' })}</div>
      <div class="imp-banner-top">
        <div class="imp-brand-lockup">
          <span class="imp-brand-tile" data-mantu-logo>${mantuMarkSvg({ className: 'mantu-mark-svg', label: 'Mantu Group' })}</span>
          <span class="imp-brand-eyebrow">Mantu Group · Métis ExCom Cockpit</span>
        </div>
        <div class="imp-banner-meta">
          <span class="imp-privacy-badge" data-privacy-badge>Zero message content${isExcom ? ' · Zero PII (ExCom Safe)' : ' · Metadata & counts only'}</span>
          <span class="imp-window-tag">Window: ${esc(winDisplay)}</span>
        </div>
      </div>
      <h2 class="imp-headline">${esc(report.summary.headline)}</h2>
      <p class="imp-subline">${esc(report.summary.subline)}</p>
      <div class="imp-hero-ribbon" data-impact-hero-ribbon>
        <div class="imp-hero-stat">
          <small>Fleet Adoption</small>
          <strong>${esc(fmtPct(a.adoptionRatePct))}</strong>
          <span>${fmtInt(a.activeInWindow)} / ${fmtInt(a.provisionedUsers)} active</span>
        </div>
        <div class="imp-hero-stat">
          <small>Messages (${esc(winShort)})</small>
          <strong>${fmtInt(u.messagesWindow)}</strong>
          <span>${u.messagesPerActiveUser != null ? `${u.messagesPerActiveUser} / active user` : 'Zero content logged'}</span>
        </div>
        <div class="imp-hero-stat">
          <small>AI Spend</small>
          <strong>${esc(fmtUsd(c.totalSpendUsd))}</strong>
          <span>${esc(fmtUsd(c.costPerActiveUserUsd))} / active user</span>
        </div>
        <div class="imp-hero-stat imp-hero-stat-accent">
          <small>Business Value</small>
          <strong>${esc(heroValueMain)}</strong>
          <span>${v.roiMultiple != null ? `${v.roiMultiple}x ROI` : `${v.hoursSavedWindow}h saved`}</span>
        </div>
      </div>
    </article>

    <div class="imp-kpis" data-impact-kpis>
      <article class="card kpi">
        <div class="kpi-top"><h3>Active Users (${esc(winShort)})</h3>${fmtDelta(a.activeDeltaPct)}</div>
        <div class="n">${fmtInt(a.activeInWindow)} <span class="imp-n-denom">/ ${fmtInt(a.provisionedUsers)}</span></div>
        <div class="sub">DAU ${a.dau} · WAU ${a.wau} · MAU ${a.mau} · Stickiness ${esc(fmtPct(a.dauMauStickinessPct))}</div>
        ${bklitSparkline(dailyUsersSeries, { id: `u-${days}`, unitLabel: 'active users', labels: u.daily.map((d) => d.label) })}
      </article>
      <article class="card kpi">
        <div class="kpi-top"><h3>Messages Sent (No Content)</h3>${fmtDelta(u.messagesDeltaPct)}</div>
        <div class="n">${fmtInt(u.messagesWindow)}</div>
        <div class="sub">${u.messagesPerActiveUser != null ? `${u.messagesPerActiveUser} msgs / active user` : '0 active users'} · ${u.avgMessagesPerDay} / day</div>
        ${bklitSparkline(dailyMsgSeries, { id: `m-${days}`, unitLabel: 'msgs', labels: u.daily.map((d) => d.label) })}
      </article>
      <article class="card kpi">
        <div class="kpi-top"><h3>Workflow Outcomes</h3><span class="pill up">${esc(fmtPct(u.crmSuccessRatePct))} CRM</span></div>
        <div class="n">${fmtInt(u.recapsWindow)} <span class="imp-n-denom">recaps</span></div>
        <div class="sub">${fmtInt(u.crmSuccessWindow)} / ${fmtInt(u.crmAttemptedWindow)} CRM pushes · ${fmtInt(u.sessionsWindow)} sessions</div>
        ${bklitSparkline(dailyRecapSeries, { id: `r-${days}`, unitLabel: 'recaps', labels: u.daily.map((d) => d.label) })}
      </article>
      <article class="card kpi">
        <div class="kpi-top"><h3>AI Spend & Unit Cost</h3>${fmtDelta(c.spendDeltaPct)}</div>
        <div class="n">${esc(fmtUsd(c.totalSpendUsd))}</div>
        <div class="sub">${esc(fmtUsd(c.costPerActiveUserUsd))} / active user · ${esc(fmtUsd(c.costPerMessageUsd, 4))} / msg</div>
        ${bklitSparkline(dailySpendSeries, { id: `s-${days}`, unitLabel: 'USD', labels: u.daily.map((d) => d.label) })}
      </article>
      <article class="card kpi">
        <div class="kpi-top"><h3>Cache & Local Efficiency</h3><span class="pill">${esc(fmtPct(c.cliZeroCostSharePct))} zero-cost</span></div>
        <div class="n">${esc(fmtPct(c.cacheHitPct))}</div>
        <div class="sub">Cache saved ${c.cacheSavedUsd != null ? esc(fmtUsd(c.cacheSavedUsd)) : 'not reported'} · ${esc(fmtTokens(c.totalTokensReported))} tokens</div>
        <div class="imp-meter-bar">${percentBar(c.meteringCoveragePct ?? 0, 'imp-meter-fill')}</div>
      </article>
      <article class="card kpi imp-kpi-value">
        <div class="kpi-top"><h3>Business Value & ROI</h3>${v.roiMultiple != null ? `<span class="imp-roi-pill">${v.roiMultiple}x ROI</span>` : '<span class="pill">estimate</span>'}</div>
        <div class="n">${esc(heroValueMain)}</div>
        <div class="sub">${esc(heroValueSub)}</div>
        <div class="imp-kpi-foot">${v.annualizedTotalValue != null ? `${esc(fmtMoney(v.annualizedTotalValue, v.currency))} annualized value` : 'Configure hourly rate or replaced tool below'}</div>
      </article>
    </div>

    <div class="imp-pair">
      <article class="card" data-impact-rings>
        <p class="eyebrow">Adoption Health Rings</p>
        ${renderAdoptionRings(report)}
      </article>
      <article class="card" data-impact-gauge>
        <p class="eyebrow">AI Efficiency & Cache Dial</p>
        ${renderEfficiencyGauge(report)}
      </article>
    </div>

    <div class="imp-pair">
      <article class="card" data-impact-funnel>
        <p class="eyebrow">Change Management Adoption Funnel</p>
        ${renderFunnel(a.funnel, report.summary.topBottleneck)}
      </article>
      <article class="card" data-impact-trend>
        <div class="imp-card-head">
          <p class="eyebrow">Daily Active Users & Message Volume (${esc(winShort)})</p>
          <div class="imp-legend">
            <span><i class="imp-leg-bar"></i>Messages</span>
            <span><i class="imp-leg-line"></i>Active users</span>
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
        <p class="eyebrow">Weekly Retention Cohorts (Sustained Habit)</p>
        <p class="muted imp-small-note">Share of users installed in a given week who remained active in subsequent weeks.</p>
        ${renderCohorts(a.cohorts)}
      </article>
      <article class="card">
        <p class="eyebrow">Usage Depth & Workflow Mix (Zero Content)</p>
        ${renderUsageDepth(report)}
      </article>
    </div>

    <div class="imp-pair">
      <article class="card">
        <p class="eyebrow">Unit Economics by Provider & Model</p>
        ${renderProviderTable(c.byProvider)}
      </article>
      <article class="card">
        <p class="eyebrow">ExCom Value & ROI Audit Ledger</p>
        ${renderValueLedger(report, isExcom)}
      </article>
    </div>

    <div class="imp-pair">
      <article class="card">
        <p class="eyebrow">Business Unit / Group Scorecard</p>
        ${renderGroupTable(report.groups)}
      </article>
      <article class="card" data-impact-geo-map>
        <p class="eyebrow">Geographic Footprint & User Map</p>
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
        ${renderCountryTable(report.countries)}
      </article>
    </div>

    <article class="card">
      <p class="eyebrow">Deployed Apps & Fleet Version Coverage</p>
      ${renderFleetVersions(report.fleet)}
    </article>

    ${isExcom ? '' : renderRoster(report.users, ctx.now, days)}
  </div>`
}

export function renderImpact(data: DashboardPayload, ctx: RenderCtx): string {
  return renderImpactContent(data.impact, ctx)
}
