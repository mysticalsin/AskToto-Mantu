/**
 * Interactive client controller for the ExCom Value, Cost & Change Management page (`#impact`).
 *
 * Handles:
 *  - 3-tab Executive Brief navigation (`brief` | `adoption` | `economics`)
 *  - Bookmarkable URL hash query params (`#impact?days=30&tab=brief&mode=excom&bu=Sales&country=FR`)
 *  - Window selector (7d / 30d / 90d / all) via `GET /v1/admin/impact.json?days=...&mode=...`
 *  - 1-click ExCom Presentation Mode + floating "Exit ExCom Mode" button + Read-Only Viewer lock
 *  - Interactive Cross-Filtering across BU Scorecard, Funnel stages, Narrative actions, Countries, and Roster
 *  - Sortable BU / Group RAG Scorecard columns
 *  - License Waste: "Export BU nudge list (CSV)" + 2-step dry-run guarded "Preview & reclaim dormant seats"
 *  - Copy ExCom Markdown Brief, Print / Save PDF (with optional print-roster toggle), and EUR/FX assumptions form
 *  - Hover + iPad touch (`pointerdown`) tooltips on the Impact User Footprint Map
 */
import type { Role } from '../../src/access'
import type { DashboardPayload } from '../../src/dashboard'
import type { DormantSeatCandidate, ImpactPrivacyMode, ImpactReport, ImpactWindowDays } from '../../src/impact'
import { esc } from '../../src/render'
import { buildExcomMarkdownBrief, renderImpactContent, type ImpactTab } from '../../src/render/pages/impact'
import { DEFAULT_FX_RATES, type SettingsCurrency } from '../../src/routes/settings-store'
import { api } from '../api'
import { bindBklitCharts } from '../bklit-interact'
import { bindMotion } from '../motion-bind'
import { toast } from '../toasts'

let currentDays: ImpactWindowDays = 30
let currentMode: ImpactPrivacyMode = 'change'
let currentTab: ImpactTab = 'brief'
let currentRole: Role = 'admin'
let filterBu = ''
let filterStage = ''
let filterCountry = ''
let groupSortCol = ''
let groupSortAsc = false
let latestReport: ImpactReport | null = null

function activeTheme(): 'light' | 'dark' | 'system' {
  var attr = document.documentElement.getAttribute('data-theme')
  return attr === 'light' || attr === 'dark' ? attr : 'system'
}

function isOnImpactHash(): boolean {
  var hash = (location.hash || '#overview').replace(/^#/, '')
  return hash.split('?')[0] === 'impact'
}

function syncExcomChrome(mode: ImpactPrivacyMode): void {
  if (typeof document === 'undefined' || !document.body || !document.body.classList) return
  var onImpact = isOnImpactHash()
  var isPresent = mode === 'excom' && onImpact && currentRole !== 'viewer'
  document.body.classList.toggle('excom-present', isPresent)
}

function readHashParams(): {
  days?: ImpactWindowDays
  mode?: ImpactPrivacyMode
  tab?: ImpactTab
  bu?: string
  country?: string
  stage?: string
} {
  var raw = (location.hash || '').replace(/^#/, '')
  var qIdx = raw.indexOf('?')
  if (qIdx < 0) return {}
  var params = new URLSearchParams(raw.slice(qIdx + 1))
  var out: {
    days?: ImpactWindowDays
    mode?: ImpactPrivacyMode
    tab?: ImpactTab
    bu?: string
    country?: string
    stage?: string
  } = {}
  var d = params.get('days')
  if (d === 'all') out.days = 'all'
  else if (d === '7') out.days = 7
  else if (d === '30') out.days = 30
  else if (d === '90') out.days = 90
  var m = params.get('mode')
  if (m === 'excom' || m === 'change') out.mode = m
  var t = params.get('tab')
  if (t === 'brief' || t === 'adoption' || t === 'economics') out.tab = t
  var bu = params.get('bu')
  if (bu) out.bu = bu
  var c = params.get('country')
  if (c) out.country = c
  var st = params.get('stage')
  if (st) out.stage = st
  return out
}

function writeHashParams(): void {
  if (!isOnImpactHash()) return
  if (typeof history === 'undefined' || typeof history.replaceState !== 'function') return
  var params = new URLSearchParams()
  params.set('days', String(currentDays))
  params.set('tab', currentTab)
  params.set('mode', currentRole === 'viewer' ? 'excom' : currentMode)
  if (filterBu) params.set('bu', filterBu)
  if (filterCountry) params.set('country', filterCountry)
  if (filterStage) params.set('stage', filterStage)
  var nextHash = '#impact?' + params.toString()
  if (location.hash !== nextHash) {
    try {
      history.replaceState(null, '', location.pathname + location.search + nextHash)
    } catch {
      /* ignore sandboxed history restrictions */
    }
  }
}

function setActiveTab(section: HTMLElement, tab: ImpactTab): void {
  currentTab = tab
  var root = section.querySelector<HTMLElement>('[data-impact-root]')
  if (root) root.setAttribute('data-impact-active-tab', tab)
  section.querySelectorAll<HTMLElement>('[data-impact-tab]').forEach(function (btn) {
    var on = btn.getAttribute('data-impact-tab') === tab
    btn.classList.toggle('on', on)
    btn.setAttribute('aria-selected', on ? 'true' : 'false')
  })
  section.querySelectorAll<HTMLElement>('[data-impact-pane]').forEach(function (pane) {
    pane.hidden = pane.getAttribute('data-impact-pane') !== tab
  })
  writeHashParams()
}

function matchesStageFilter(rowStage: string, activeStage: string): boolean {
  if (!activeStage) return true
  if (activeStage === 'provisioned') return true
  if (activeStage === 'installed') return rowStage !== 'invited'
  if (activeStage === 'activated') return rowStage === 'activated' || rowStage === 'habitual' || rowStage === 'champion'
  if (activeStage === 'habitual') return rowStage === 'habitual' || rowStage === 'champion'
  return rowStage === activeStage
}

function renderFilterChips(section: HTMLElement): void {
  var bar = section.querySelector<HTMLElement>('[data-impact-filters]')
  if (!bar) return
  var chips: string[] = []
  if (filterBu) {
    chips.push(
      '<button type="button" class="imp-filter-chip" data-clear-filter="bu">BU: ' +
        esc(filterBu) +
        ' <span aria-hidden="true">×</span></button>'
    )
  }
  if (filterStage) {
    chips.push(
      '<button type="button" class="imp-filter-chip" data-clear-filter="stage">Stage: ' +
        esc(filterStage) +
        ' <span aria-hidden="true">×</span></button>'
    )
  }
  if (filterCountry) {
    chips.push(
      '<button type="button" class="imp-filter-chip" data-clear-filter="country">Country: ' +
        esc(filterCountry) +
        ' <span aria-hidden="true">×</span></button>'
    )
  }
  if (!chips.length) {
    bar.hidden = true
    bar.innerHTML = ''
    return
  }
  bar.hidden = false
  bar.innerHTML =
    chips.join('') + '<button type="button" class="imp-filter-clear" data-clear-filter="all">Clear all</button>'

  bar.querySelectorAll<HTMLElement>('[data-clear-filter]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var which = btn.getAttribute('data-clear-filter')
      if (which === 'bu' || which === 'all') filterBu = ''
      if (which === 'stage' || which === 'all') filterStage = ''
      if (which === 'country' || which === 'all') filterCountry = ''
      applyCrossFilters(section)
    })
  })
}

function applyRosterFilters(section: HTMLElement): void {
  var activeFilterBtn = section.querySelector<HTMLElement>('[data-roster-filter].on')
  var filter = activeFilterBtn?.getAttribute('data-roster-filter') || 'all'
  var searchEl = section.querySelector<HTMLInputElement>('[data-roster-search]')
  var q = (searchEl?.value || '').trim().toLowerCase()
  var sortEl = section.querySelector<HTMLSelectElement>('[data-roster-sort]')
  var sortBy = sortEl?.value || 'msgs'
  var tbody = section.querySelector<HTMLElement>('[data-roster-tbody]')
  if (!tbody) return

  var rows = Array.from(tbody.querySelectorAll<HTMLElement>('[data-roster-row]'))
  rows.sort(function (a, b) {
    var attr =
      sortBy === 'days'
        ? 'data-days'
        : sortBy === 'spend'
          ? 'data-spend'
          : sortBy === 'last'
            ? 'data-last'
            : 'data-msgs'
    var av = Number(a.getAttribute(attr) || 0)
    var bv = Number(b.getAttribute(attr) || 0)
    return bv - av
  })
  rows.forEach(function (row) {
    tbody!.appendChild(row)
    var cohort = row.getAttribute('data-cohort') || ''
    var stage = row.getAttribute('data-stage') || ''
    var bu = (row.getAttribute('data-bu') || '').toLowerCase()
    var country = (row.getAttribute('data-country') || '').toLowerCase()
    var blob = row.getAttribute('data-q') || ''
    var matchCohort = filter === 'all' || cohort === filter
    var matchSearch = !q || blob.indexOf(q) >= 0
    var matchBu = !filterBu || bu === filterBu.toLowerCase()
    var matchCountry = !filterCountry || country === filterCountry.toLowerCase()
    var matchStage = matchesStageFilter(stage, filterStage)
    row.hidden = !(matchCohort && matchSearch && matchBu && matchCountry && matchStage)
  })
}

function stageDisplayLabel(stageId: string): string {
  if (stageId === 'provisioned') return 'Provisioned'
  if (stageId === 'installed') return 'Installed'
  if (stageId === 'activated') return 'Activated'
  if (stageId === 'habitual') return 'Habitual'
  if (stageId === 'champion') return 'Champion'
  return stageId
}

function renderStageSummaryBanner(section: HTMLElement, matchingBuCount: number, totalBuCount: number): void {
  var banner = section.querySelector<HTMLElement>('[data-impact-stage-banner]')
  if (!banner) return
  if (!filterStage) {
    banner.hidden = true
    banner.innerHTML = ''
    return
  }
  var stageEl = section.querySelector<SVGElement>('[data-bk-funnel-stage="' + filterStage + '"]')
  var reportStage = latestReport?.adoption.funnel.find(function (s) {
    return s.id === filterStage
  })
  var label = reportStage?.label || stageEl?.getAttribute('data-stage-label') || stageDisplayLabel(filterStage)
  var count = reportStage != null ? reportStage.count : Number(stageEl?.getAttribute('data-stage-count') || 0)
  var pctRaw =
    reportStage?.pctOfProvisioned != null
      ? String(reportStage.pctOfProvisioned)
      : stageEl?.getAttribute('data-stage-pct') || ''
  var desc =
    reportStage?.description ||
    stageEl?.getAttribute('data-stage-desc') ||
    'Filtered to users at or above this funnel stage.'
  var userNoun = count === 1 ? 'user' : 'users'
  var pctClause = pctRaw ? ' (' + esc(pctRaw) + '% of provisioned)' : ''
  var buClause =
    totalBuCount > 0
      ? matchingBuCount > 0
        ? 'Showing ' + matchingBuCount + ' of ' + totalBuCount + ' BUs with ' + esc(label) + ' users'
        : '0 of ' + totalBuCount + ' BUs currently have ' + esc(label) + ' users'
      : ''

  banner.hidden = false
  banner.innerHTML =
    '<div class="imp-stage-banner-main">' +
    '<span class="imp-stage-banner-pill">Stage: ' +
    esc(label) +
    '</span>' +
    '<div class="imp-stage-banner-copy">' +
    '<strong>' +
    count.toLocaleString('en-US') +
    ' ' +
    userNoun +
    pctClause +
    '</strong>' +
    '<small>' +
    esc(desc) +
    '</small>' +
    '</div>' +
    '</div>' +
    '<div class="imp-stage-banner-meta">' +
    (buClause ? '<span>' + buClause + '</span>' : '') +
    '<button type="button" class="imp-filter-clear" data-clear-stage-banner>Clear stage</button>' +
    '</div>'

  var clearBtn = banner.querySelector<HTMLElement>('[data-clear-stage-banner]')
  if (clearBtn) {
    clearBtn.addEventListener('click', function () {
      filterStage = ''
      applyCrossFilters(section)
    })
  }
}

function applyCrossFilters(section: HTMLElement): void {
  renderFilterChips(section)
  // Highlight & filter BU rows (supports both BU click AND Funnel stage filtering even in ExCom/Viewer mode)
  var buRows = Array.from(section.querySelectorAll<HTMLElement>('[data-impact-groups-tbody] tr[data-filter-bu]'))
  var stageAttr = filterStage ? 'data-stage-' + filterStage : ''
  var stageLabelText = filterStage ? stageDisplayLabel(filterStage) : ''
  var matchingBuCount = 0
  buRows.forEach(function (row) {
    var bu = row.getAttribute('data-filter-bu') || ''
    var matchBu = !filterBu || bu.toLowerCase() === filterBu.toLowerCase()
    var stageCount = stageAttr ? Number(row.getAttribute(stageAttr) || 0) : 0
    var provCount = Number(row.getAttribute('data-stage-provisioned') || 0)
    var matchStage = !filterStage || stageCount > 0
    if (filterStage && stageCount > 0) matchingBuCount++

    row.classList.toggle('is-selected', Boolean(filterBu) && matchBu)
    row.classList.toggle('is-stage-match', Boolean(filterStage) && stageCount > 0)
    row.hidden = !(matchBu && matchStage)

    var badge = row.querySelector<HTMLElement>('[data-bu-stage-badge]')
    if (badge) {
      if (filterStage && stageCount > 0) {
        var share = provCount > 0 ? Math.round((stageCount / provCount) * 100) : 0
        badge.textContent = stageCount + ' ' + stageLabelText + ' (' + share + '%)'
        badge.hidden = false
      } else {
        badge.textContent = ''
        badge.hidden = true
      }
    }
  })

  renderStageSummaryBanner(section, matchingBuCount, buRows.length)

  // Highlight funnel stage
  section.querySelectorAll<SVGElement>('[data-bk-funnel-stage]').forEach(function (st) {
    var id = st.getAttribute('data-bk-funnel-stage') || ''
    st.classList.toggle('is-active', Boolean(filterStage) && id === filterStage)
  })
  var funnelWrap = section.querySelector<HTMLElement>('[data-bk-funnel]')
  if (funnelWrap) funnelWrap.classList.toggle('is-hovering', Boolean(filterStage))

  // Highlight & filter country rows + map paths
  section
    .querySelectorAll<HTMLElement>('[data-impact-countries] tbody tr[data-filter-country]')
    .forEach(function (row) {
      var c = row.getAttribute('data-filter-country') || ''
      var match = !filterCountry || c.toLowerCase() === filterCountry.toLowerCase()
      row.classList.toggle('is-selected', Boolean(filterCountry) && match)
      row.hidden = Boolean(filterCountry) && !match
    })
  section.querySelectorAll<SVGElement>('[data-impact-geo-map] .corner-map-svg path[data-iso]').forEach(function (p) {
    var iso = (p.getAttribute('data-iso') || '').toUpperCase()
    p.classList.toggle('is-selected', Boolean(filterCountry) && iso === filterCountry.toUpperCase())
  })

  applyRosterFilters(section)
  writeHashParams()
}

function sortGroupTable(section: HTMLElement, col: string): void {
  var tbody = section.querySelector<HTMLElement>('[data-impact-groups-tbody]')
  if (!tbody) return
  if (groupSortCol === col) groupSortAsc = !groupSortAsc
  else {
    groupSortCol = col
    groupSortAsc = col === 'name' || col === 'rag'
  }
  var rows = Array.from(tbody.querySelectorAll<HTMLElement>('tr'))
  rows.sort(function (a, b) {
    var av = a.getAttribute('data-sort-' + col) || ''
    var bv = b.getAttribute('data-sort-' + col) || ''
    var cmp = col === 'name' ? av.localeCompare(bv) : Number(av) - Number(bv)
    return groupSortAsc ? cmp : -cmp
  })
  rows.forEach(function (r) {
    tbody!.appendChild(r)
  })
  section.querySelectorAll<HTMLElement>('[data-sort-col]').forEach(function (btn) {
    btn.classList.toggle('is-sorted', btn.getAttribute('data-sort-col') === col)
  })
}

function csvCell(raw: unknown): string {
  var s = String(raw ?? '')
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s
}

function downloadCsvFile(filename: string, rows: string[][]): void {
  var body = rows
    .map(function (r) {
      return r.map(csvCell).join(',')
    })
    .join('\n')
  var blob = new Blob([body], { type: 'text/csv;charset=utf-8' })
  var url = URL.createObjectURL(blob)
  var a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(function () {
    URL.revokeObjectURL(url)
  }, 1000)
}

function exportBuNudgeCsv(report: ImpactReport | null): void {
  if (!report) {
    toast({ kind: 'error', text: 'Load impact data first to export the BU nudge list.' })
    return
  }
  var header: string[]
  var dataRows: string[][]
  if (report.users && report.users.length) {
    header = ['Business Unit', 'User', 'Email', 'Stage', 'Messages (Window)', 'Recommended Action']
    dataRows = report.users
      .filter(function (u) {
        if (filterBu && u.groupName.toLowerCase() !== filterBu.toLowerCase()) return false
        return u.stage === 'dormant' || u.stage === 'installed' || u.stage === 'invited' || u.stage === 'activated'
      })
      .map(function (u) {
        return [u.groupName, u.displayName, u.email || '', u.stage, String(u.messagesWindow), u.nextAction]
      })
  } else {
    header = [
      'Business Unit',
      'Dormant Licensed Seats',
      'Estimated Monthly Waste (' + report.licenseWaste.currency + ')'
    ]
    dataRows = report.licenseWaste.byGroup
      .filter(function (g) {
        return !filterBu || g.group.toLowerCase() === filterBu.toLowerCase()
      })
      .map(function (g) {
        return [g.group, String(g.dormantCount), String(g.monthlyWaste)]
      })
  }
  downloadCsvFile('metis-bu-nudge-list.csv', [header].concat(dataRows))
  toast({ kind: 'ok', text: 'Exported BU nudge list (' + dataRows.length + ' rows).' })
}

async function refreshImpact(section: HTMLElement, days: ImpactWindowDays, mode: ImpactPrivacyMode): Promise<void> {
  currentDays = days
  currentMode = currentRole === 'viewer' ? 'excom' : mode
  var res = (await api('/v1/admin/impact.json?days=' + days + '&mode=' + currentMode)) as {
    ok?: boolean
    role?: Role
    impact?: ImpactReport
    error?: string
  }
  if (!res || res.ok !== true || !res.impact) {
    toast({ kind: 'error', text: (res && res.error) || 'Could not load Impact dashboard.' })
    return
  }
  if (res.role) currentRole = res.role
  latestReport = res.impact
  section.innerHTML = renderImpactContent(
    res.impact,
    { now: Date.now(), theme: activeTheme() },
    {
      role: currentRole,
      activeTab: currentTab
    }
  )
  syncExcomChrome(currentMode)
  bindMotion(section)
  bindBklitCharts(section)
  bindSectionControls(section)
  applyCrossFilters(section)
}

function bindSectionControls(section: HTMLElement): void {
  // 1. 3-Tab switching
  section.querySelectorAll<HTMLElement>('[data-impact-tab]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var tab = (btn.getAttribute('data-impact-tab') || 'brief') as ImpactTab
      setActiveTab(section, tab)
    })
  })

  // 2. Window & Mode selectors
  section.querySelectorAll<HTMLElement>('[data-impact-window]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var raw = btn.getAttribute('data-impact-window') || '30'
      var days: ImpactWindowDays = raw === 'all' ? 'all' : Number(raw) === 7 ? 7 : Number(raw) === 90 ? 90 : 30
      void refreshImpact(section, days, currentMode)
    })
  })

  section.querySelectorAll<HTMLElement>('[data-impact-mode]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      if (currentRole === 'viewer') return
      var mode: ImpactPrivacyMode = btn.getAttribute('data-impact-mode') === 'excom' ? 'excom' : 'change'
      void refreshImpact(section, currentDays, mode)
    })
  })

  // 3. Floating "Exit ExCom Mode" button
  var exitBtn = section.querySelector<HTMLElement>('[data-impact-exit-excom]')
  if (exitBtn) {
    exitBtn.addEventListener('click', function () {
      if (currentRole === 'viewer') return
      void refreshImpact(section, currentDays, 'change')
    })
  }

  // 4. Copy Exec Brief (Markdown) & Print
  var copyBtn = section.querySelector<HTMLElement>('[data-impact-copy-brief]')
  if (copyBtn) {
    copyBtn.addEventListener('click', async function () {
      var report = latestReport
      if (!report) {
        var res = (await api('/v1/admin/impact.json?days=' + currentDays + '&mode=excom')) as {
          ok?: boolean
          impact?: ImpactReport
        }
        if (res && res.ok && res.impact) report = res.impact
      }
      if (!report) {
        toast({ kind: 'error', text: 'Could not prepare ExCom brief.' })
        return
      }
      var text = buildExcomMarkdownBrief(report)
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(text)
          toast({ kind: 'ok', text: 'ExCom Markdown brief copied (zero PII, zero content).' })
        } else {
          toast({ kind: 'error', text: 'Clipboard API unavailable in this browser.' })
        }
      } catch {
        toast({ kind: 'error', text: 'Could not copy brief to clipboard.' })
      }
    })
  }

  var printBtn = section.querySelector<HTMLElement>('[data-impact-print]')
  if (printBtn) {
    printBtn.addEventListener('click', function () {
      if (typeof window !== 'undefined' && typeof window.print === 'function') window.print()
    })
  }

  var printRosterCb = section.querySelector<HTMLInputElement>('[data-print-include-roster]')
  if (printRosterCb) {
    printRosterCb.addEventListener('change', function () {
      if (document.body && document.body.classList) {
        document.body.classList.toggle('imp-print-roster', printRosterCb!.checked)
      }
    })
  }

  // 5. Inline EUR/FX Value Assumptions Form
  var valueForm = section.querySelector<HTMLFormElement>('[data-impact-value-form]')
  if (valueForm) {
    var curSel = valueForm.querySelector<HTMLSelectElement>('[data-impact-currency-select]')
    var fxIn = valueForm.querySelector<HTMLInputElement>('input[name="usdToCurrencyRate"]')
    if (curSel && fxIn) {
      curSel.addEventListener('change', function () {
        var rate = DEFAULT_FX_RATES[curSel!.value as SettingsCurrency]
        if (rate != null) fxIn!.value = String(rate)
      })
    }
    valueForm.addEventListener('submit', async function (e) {
      e.preventDefault()
      var fd = new FormData(valueForm as HTMLFormElement)
      var rawRate = String(fd.get('hourlyRate') || '').trim()
      var rawTool = String(fd.get('replacedToolName') || '').trim()
      var rawMonthly = String(fd.get('replacedToolMonthlyPerSeat') || '').trim()
      var rawFx = String(fd.get('usdToCurrencyRate') || '').trim()
      var payload: Record<string, unknown> = {
        currency: String(fd.get('currency') || 'EUR'),
        hourlyRate: rawRate === '' ? null : Number(rawRate),
        replacedToolName: rawTool === '' ? null : rawTool,
        replacedToolMonthlyPerSeat: rawMonthly === '' ? null : Number(rawMonthly)
      }
      if (rawFx !== '') payload.usdToCurrencyRate = Number(rawFx)
      var res = (await api('/v1/admin/settings.json', payload, 'PATCH')) as { ok?: boolean; error?: string }
      if (res && res.ok) {
        toast({ kind: 'ok', text: 'ExCom currency & value assumptions saved.' })
        void refreshImpact(section, currentDays, currentMode)
      } else {
        toast({ kind: 'error', text: (res && res.error) || 'Could not save value assumptions.' })
      }
    })
  }

  // 6. Cross-filtering: BU rows, Narrative action buttons, Waste BU chips, Funnel stages, Country rows
  section.querySelectorAll<HTMLElement>('[data-filter-bu]').forEach(function (el) {
    el.addEventListener('click', function () {
      var bu = el.getAttribute('data-filter-bu') || ''
      filterBu = filterBu.toLowerCase() === bu.toLowerCase() ? '' : bu
      applyCrossFilters(section)
    })
  })

  section.querySelectorAll<SVGElement>('[data-bk-funnel-stage]').forEach(function (stage) {
    stage.addEventListener('click', function () {
      var id = stage.getAttribute('data-bk-funnel-stage') || ''
      filterStage = filterStage === id ? '' : id
      applyCrossFilters(section)
    })
  })

  section.querySelectorAll<HTMLElement>('[data-filter-country]').forEach(function (el) {
    el.addEventListener('click', function () {
      var c = el.getAttribute('data-filter-country') || ''
      filterCountry = filterCountry.toLowerCase() === c.toLowerCase() ? '' : c
      applyCrossFilters(section)
    })
  })

  // 7. Sortable BU Scorecard headers
  section.querySelectorAll<HTMLElement>('[data-sort-col]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var col = btn.getAttribute('data-sort-col') || ''
      if (col) sortGroupTable(section, col)
    })
  })

  // 8. License Waste: Export BU Nudge CSV + 2-Step Dry-Run Reclaim
  var nudgeBtn = section.querySelector<HTMLElement>('[data-export-nudge-csv]')
  if (nudgeBtn) {
    nudgeBtn.addEventListener('click', async function () {
      if (!latestReport) {
        var res = (await api('/v1/admin/impact.json?days=' + currentDays + '&mode=' + currentMode)) as {
          ok?: boolean
          impact?: ImpactReport
        }
        if (res && res.ok && res.impact) latestReport = res.impact
      }
      exportBuNudgeCsv(latestReport)
    })
  }

  var reclaimBtn = section.querySelector<HTMLButtonElement>('[data-reclaim-preview]')
  var reclaimPanel = section.querySelector<HTMLElement>('[data-reclaim-panel]')
  if (reclaimBtn && reclaimPanel) {
    reclaimBtn.addEventListener('click', async function () {
      var threshold = Number(reclaimBtn!.getAttribute('data-threshold-days') || 14)
      reclaimBtn!.disabled = true
      var res = (await api('/v1/admin/impact/reclaim-dormant', {
        dryRun: true,
        thresholdDays: threshold,
        groupName: filterBu || undefined
      })) as { ok?: boolean; count?: number; seats?: DormantSeatCandidate[]; error?: string }
      reclaimBtn!.disabled = false
      if (!res || !res.ok || !Array.isArray(res.seats)) {
        toast({ kind: 'error', text: (res && res.error) || 'Could not preview dormant seats.' })
        return
      }
      if (!res.seats.length) {
        reclaimPanel!.hidden = false
        reclaimPanel!.innerHTML = '<p class="sub muted">No dormant licensed seats match this criteria.</p>'
        return
      }
      var seats = res.seats
      var rowsHtml = seats
        .map(function (s) {
          return (
            '<tr><td>' +
            esc(s.email || s.hostname || s.deviceId) +
            '</td><td>' +
            esc(s.groupName) +
            '</td><td class="num">' +
            s.daysInactive +
            'd</td></tr>'
          )
        })
        .join('')
      reclaimPanel!.hidden = false
      reclaimPanel!.innerHTML =
        '<p class="sub"><strong>Dry-run preview:</strong> ' +
        seats.length +
        ' dormant licensed seat(s) inactive &gt;' +
        threshold +
        'd will be revoked.</p>' +
        '<div class="imp-table-wrap"><table><thead><tr><th>Seat / Email</th><th>BU</th><th class="num">Inactive</th></tr></thead><tbody>' +
        rowsHtml +
        '</tbody></table></div>' +
        '<div class="imp-reclaim-actions">' +
        '<button type="button" class="danger" data-reclaim-confirm>Confirm &amp; reclaim ' +
        seats.length +
        ' seat(s)</button>' +
        '<button type="button" class="tool" data-reclaim-cancel>Cancel</button>' +
        '</div>'

      var cancelBtn = reclaimPanel!.querySelector<HTMLElement>('[data-reclaim-cancel]')
      if (cancelBtn) {
        cancelBtn.addEventListener('click', function () {
          reclaimPanel!.hidden = true
          reclaimPanel!.innerHTML = ''
        })
      }
      var confirmBtn = reclaimPanel!.querySelector<HTMLButtonElement>('[data-reclaim-confirm]')
      if (confirmBtn) {
        confirmBtn.addEventListener('click', async function () {
          confirmBtn!.disabled = true
          var execRes = (await api('/v1/admin/impact/reclaim-dormant', {
            dryRun: false,
            thresholdDays: threshold,
            deviceIds: seats.map(function (s) {
              return s.deviceId
            })
          })) as { ok?: boolean; reclaimedCount?: number; error?: string }
          confirmBtn!.disabled = false
          if (execRes && execRes.ok) {
            toast({ kind: 'ok', text: 'Reclaimed ' + (execRes.reclaimedCount ?? seats.length) + ' dormant seat(s).' })
            reclaimPanel!.hidden = true
            void refreshImpact(section, currentDays, currentMode)
          } else {
            toast({ kind: 'error', text: (execRes && execRes.error) || 'Could not reclaim dormant seats.' })
          }
        })
      }
    })
  }

  // 9. Roster filters & search
  section.querySelectorAll<HTMLElement>('[data-roster-filter]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      section.querySelectorAll<HTMLElement>('[data-roster-filter]').forEach(function (other) {
        other.classList.toggle('on', other === btn)
      })
      applyRosterFilters(section)
    })
  })

  var searchEl = section.querySelector<HTMLInputElement>('[data-roster-search]')
  if (searchEl) {
    searchEl.addEventListener('input', function () {
      applyRosterFilters(section)
    })
  }

  var sortEl = section.querySelector<HTMLSelectElement>('[data-roster-sort]')
  if (sortEl) {
    sortEl.addEventListener('change', function () {
      applyRosterFilters(section)
    })
  }

  // 10. Interactive hover + iPad touch (`pointerdown`) tooltips & click-to-filter on Impact Map
  var mapCard = section.querySelector<HTMLElement>('[data-impact-geo-map]')
  if (mapCard) {
    var tip = document.querySelector<HTMLDivElement>('.rt-map-tooltip')
    var showTip = function (text: string, clientX: number, clientY: number): void {
      if (!tip || !document.body.contains(tip)) {
        tip = document.createElement('div')
        tip.className = 'rt-map-tooltip'
        tip.setAttribute('role', 'tooltip')
        document.body.appendChild(tip)
      }
      tip.textContent = text
      tip.hidden = false
      tip.style.left = Math.min(window.innerWidth - 240, Math.max(8, Math.round(clientX + 12))) + 'px'
      tip.style.top = Math.min(window.innerHeight - 48, Math.max(8, Math.round(clientY + 12))) + 'px'
    }
    var hideTip = function (): void {
      if (tip) tip.hidden = true
    }
    mapCard.querySelectorAll<SVGElement>('[data-user-pin]').forEach(function (pin) {
      var city = pin.getAttribute('data-city') || ''
      var country = pin.getAttribute('data-country') || ''
      var iso = (pin.getAttribute('data-iso') || '').toUpperCase()
      var count = pin.getAttribute('data-count') || '0'
      var label = city && city !== country ? city + ', ' + country : country || city
      var text = label + ' · ' + count + (count === '1' ? ' user' : ' users')
      pin.addEventListener('mousemove', function (ev) {
        showTip(text, (ev as MouseEvent).clientX, (ev as MouseEvent).clientY)
      })
      pin.addEventListener('pointerdown', function (ev) {
        var pe = ev as PointerEvent
        if (pe.pointerType !== 'mouse') showTip(text, pe.clientX, pe.clientY)
      })
      pin.addEventListener('click', function () {
        if (iso) {
          filterCountry = filterCountry.toUpperCase() === iso ? '' : iso
          applyCrossFilters(section)
        }
      })
      pin.addEventListener('mouseleave', hideTip)
      pin.addEventListener('blur', hideTip)
    })
    mapCard.querySelectorAll<SVGElement>('.corner-map-svg path[data-iso][data-count]').forEach(function (p) {
      var country = p.getAttribute('data-country') || p.getAttribute('data-iso') || ''
      var iso = (p.getAttribute('data-iso') || '').toUpperCase()
      var count = p.getAttribute('data-count') || '0'
      var text = country + ' · ' + count + (count === '1' ? ' user' : ' users')
      p.addEventListener('mousemove', function (ev) {
        showTip(text, (ev as MouseEvent).clientX, (ev as MouseEvent).clientY)
      })
      p.addEventListener('pointerdown', function (ev) {
        var pe = ev as PointerEvent
        if (pe.pointerType !== 'mouse') showTip(text, pe.clientX, pe.clientY)
      })
      p.addEventListener('click', function () {
        if (iso) {
          filterCountry = filterCountry.toUpperCase() === iso ? '' : iso
          applyCrossFilters(section)
        }
      })
      p.addEventListener('mouseleave', hideTip)
    })
  }
}

export function initImpact(section: HTMLElement, data: DashboardPayload | null): void {
  var root = section.querySelector<HTMLElement>('[data-impact-root]')
  if (root) {
    var daysAttr = root.getAttribute('data-impact-days') || '30'
    currentDays = daysAttr === 'all' ? 'all' : Number(daysAttr) === 7 ? 7 : Number(daysAttr) === 90 ? 90 : 30
    currentMode = root.getAttribute('data-impact-privacy') === 'excom-aggregated' ? 'excom' : 'change'
    var roleAttr = root.getAttribute('data-impact-role')
    if (roleAttr === 'viewer' || roleAttr === 'admin' || roleAttr === 'owner') currentRole = roleAttr
  }
  if (data) {
    if (data.role) currentRole = data.role
    if (data.impact) latestReport = data.impact
  }

  // Restore bookmarkable hash params on load (days, tab, mode, bu, country, stage)
  var params = readHashParams()
  if (params.tab) currentTab = params.tab
  if (params.bu) filterBu = params.bu
  if (params.country) filterCountry = params.country
  if (params.stage) filterStage = params.stage

  var wantDays = params.days ?? currentDays
  var wantMode: ImpactPrivacyMode = currentRole === 'viewer' ? 'excom' : (params.mode ?? currentMode)

  bindBklitCharts(section)
  bindSectionControls(section)
  setActiveTab(section, currentTab)
  applyCrossFilters(section)
  syncExcomChrome(wantMode)

  if (isOnImpactHash() && (wantDays !== currentDays || wantMode !== currentMode)) {
    void refreshImpact(section, wantDays, wantMode)
  }
}
