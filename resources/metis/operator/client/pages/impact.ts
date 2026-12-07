/**
 * Interactive client controller for the ExCom Value, Cost & Change Management page (`#impact`).
 *
 * Handles:
 *  - Window selector (7d / 30d / 90d) via `GET /v1/admin/impact.json?days=...&mode=...`
 *  - 1-click ExCom Presentation Mode (strips individual PII server-side + hides side rail)
 *  - Copy ExCom Markdown Brief to clipboard & Print / Save as PDF
 *  - Inline ExCom Value Assumptions form (PATCH `/v1/admin/settings.json`)
 *  - Change Management roster cohort filters, search, and column sorting
 */
import type { DashboardPayload } from '../../src/dashboard'
import type { ImpactPrivacyMode, ImpactReport, ImpactWindowDays } from '../../src/impact'
import { buildExcomMarkdownBrief, renderImpactContent } from '../../src/render/pages/impact'
import { api } from '../api'
import { bindBklitCharts } from '../bklit-interact'
import { bindMotion } from '../motion-bind'
import { toast } from '../toasts'

let currentDays: ImpactWindowDays = 30
let currentMode: ImpactPrivacyMode = 'change'
let latestReport: ImpactReport | null = null

function activeTheme(): 'light' | 'dark' | 'system' {
  var attr = document.documentElement.getAttribute('data-theme')
  return attr === 'light' || attr === 'dark' ? attr : 'system'
}

function syncExcomChrome(mode: ImpactPrivacyMode): void {
  if (typeof document === 'undefined' || !document.body || !document.body.classList) return
  var onImpact = (location.hash || '#overview').replace('#', '') === 'impact'
  document.body.classList.toggle('excom-present', mode === 'excom' && onImpact)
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
    var blob = row.getAttribute('data-q') || ''
    var matchCohort = filter === 'all' || cohort === filter
    var matchSearch = !q || blob.indexOf(q) >= 0
    row.hidden = !(matchCohort && matchSearch)
  })
}

async function refreshImpact(section: HTMLElement, days: ImpactWindowDays, mode: ImpactPrivacyMode): Promise<void> {
  currentDays = days
  currentMode = mode
  var res = (await api('/v1/admin/impact.json?days=' + days + '&mode=' + mode)) as {
    ok?: boolean
    impact?: ImpactReport
    error?: string
  }
  if (!res || res.ok !== true || !res.impact) {
    toast({ kind: 'error', text: (res && res.error) || 'Could not load Impact dashboard.' })
    return
  }
  latestReport = res.impact
  section.innerHTML = renderImpactContent(res.impact, { now: Date.now(), theme: activeTheme() })
  syncExcomChrome(mode)
  bindMotion(section)
  bindBklitCharts(section)
  bindSectionControls(section)
}

function bindSectionControls(section: HTMLElement): void {
  section.querySelectorAll<HTMLElement>('[data-impact-window]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var raw = btn.getAttribute('data-impact-window') || '30'
      var days: ImpactWindowDays = raw === 'all' ? 'all' : Number(raw) === 7 ? 7 : Number(raw) === 90 ? 90 : 30
      void refreshImpact(section, days, currentMode)
    })
  })

  section.querySelectorAll<HTMLElement>('[data-impact-mode]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var mode: ImpactPrivacyMode = btn.getAttribute('data-impact-mode') === 'excom' ? 'excom' : 'change'
      void refreshImpact(section, currentDays, mode)
    })
  })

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

  var valueForm = section.querySelector<HTMLFormElement>('[data-impact-value-form]')
  if (valueForm) {
    valueForm.addEventListener('submit', async function (e) {
      e.preventDefault()
      var fd = new FormData(valueForm as HTMLFormElement)
      var rawRate = String(fd.get('hourlyRate') || '').trim()
      var rawTool = String(fd.get('replacedToolName') || '').trim()
      var rawMonthly = String(fd.get('replacedToolMonthlyPerSeat') || '').trim()
      var payload = {
        currency: String(fd.get('currency') || 'USD'),
        hourlyRate: rawRate === '' ? null : Number(rawRate),
        replacedToolName: rawTool === '' ? null : rawTool,
        replacedToolMonthlyPerSeat: rawMonthly === '' ? null : Number(rawMonthly)
      }
      var res = (await api('/v1/admin/settings.json', payload, 'PATCH')) as { ok?: boolean; error?: string }
      if (res && res.ok) {
        toast({ kind: 'ok', text: 'ExCom value assumptions saved.' })
        void refreshImpact(section, currentDays, currentMode)
      } else {
        toast({ kind: 'error', text: (res && res.error) || 'Could not save value assumptions.' })
      }
    })
  }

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

  // Interactive tooltips on the Impact User Footprint Map
  var mapCard = section.querySelector<HTMLElement>('[data-impact-geo-map]')
  if (mapCard) {
    var tip = document.querySelector<HTMLDivElement>('.rt-map-tooltip')
    var showTip = function (text: string, ev: MouseEvent): void {
      if (!tip || !document.body.contains(tip)) {
        tip = document.createElement('div')
        tip.className = 'rt-map-tooltip'
        tip.setAttribute('role', 'tooltip')
        document.body.appendChild(tip)
      }
      tip.textContent = text
      tip.hidden = false
      tip.style.left = Math.min(window.innerWidth - 240, Math.max(8, Math.round(ev.clientX + 12))) + 'px'
      tip.style.top = Math.min(window.innerHeight - 48, Math.max(8, Math.round(ev.clientY + 12))) + 'px'
    }
    var hideTip = function (): void {
      if (tip) tip.hidden = true
    }
    mapCard.querySelectorAll<SVGElement>('[data-user-pin]').forEach(function (pin) {
      var city = pin.getAttribute('data-city') || ''
      var country = pin.getAttribute('data-country') || ''
      var count = pin.getAttribute('data-count') || '0'
      var label = city && city !== country ? city + ', ' + country : country || city
      var text = label + ' · ' + count + (count === '1' ? ' user' : ' users')
      pin.addEventListener('mousemove', function (ev) {
        showTip(text, ev as MouseEvent)
      })
      pin.addEventListener('mouseleave', hideTip)
      pin.addEventListener('blur', hideTip)
    })
    mapCard.querySelectorAll<SVGElement>('.corner-map-svg path[data-iso][data-count]').forEach(function (p) {
      var country = p.getAttribute('data-country') || p.getAttribute('data-iso') || ''
      var count = p.getAttribute('data-count') || '0'
      var text = country + ' · ' + count + (count === '1' ? ' user' : ' users')
      p.addEventListener('mousemove', function (ev) {
        showTip(text, ev as MouseEvent)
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
  }
  if (data && data.impact) latestReport = data.impact
  syncExcomChrome(currentMode)
  bindBklitCharts(section)
  bindSectionControls(section)
}
