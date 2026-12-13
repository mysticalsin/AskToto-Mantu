/**
 * Overview page client wiring:
 * - Devices / OS tabs and device + event search filters
 * - Places (Countries / Regions / Cities) tabs and search filter
 * - Interactive Users Map: hover tooltips on user pins and active countries,
 *   plus click-to-filter Places by country or city.
 */
import type { DashboardPayload } from '../../src/dashboard'
import type { LiveSnapshotLike } from '../../src/spa/live-client'

const CHECKLIST_DISMISS_KEY = 'metis-operator-setup-checklist-dismissed'
let ovTip: HTMLDivElement | null = null
let ovLiveBound = false

function ensureOverviewTooltip(): HTMLDivElement {
  if (ovTip && document.body.contains(ovTip)) return ovTip
  ovTip = document.createElement('div')
  ovTip.className = 'rt-map-tooltip'
  ovTip.setAttribute('role', 'tooltip')
  ovTip.hidden = true
  document.body.appendChild(ovTip)
  return ovTip
}

function showOverviewTooltip(text: string, ev: MouseEvent): void {
  var tip = ensureOverviewTooltip()
  tip.textContent = text
  tip.hidden = false
  var x = Math.min(window.innerWidth - 240, Math.max(8, Math.round(ev.clientX + 12)))
  var y = Math.min(window.innerHeight - 48, Math.max(8, Math.round(ev.clientY + 12)))
  tip.style.left = x + 'px'
  tip.style.top = y + 'px'
}

function hideOverviewTooltip(): void {
  if (ovTip) ovTip.hidden = true
}

function wireGeoTabsAndSearch(container: ParentNode, getSelectedIso: () => string): () => void {
  var tabs = container.querySelectorAll<HTMLElement>('[data-geo-tab]')
  var panes = container.querySelectorAll<HTMLElement>('[data-geo-pane]')
  var search = container.querySelector<HTMLInputElement>('[data-geo-search]')

  var applyFilter = function (): void {
    var q = (search ? search.value : '').trim().toLowerCase()
    var iso = getSelectedIso().toLowerCase()
    container.querySelectorAll<HTMLElement>('[data-geo-pane] tbody tr[data-q]').forEach(function (row) {
      var hay = (row.getAttribute('data-q') || '').toLowerCase()
      var matchQ = !q || hay.indexOf(q) >= 0
      var matchIso = !iso || hay.indexOf(iso) >= 0
      row.hidden = !(matchQ && matchIso)
    })
  }

  tabs.forEach(function (btn) {
    btn.addEventListener('click', function () {
      var want = btn.getAttribute('data-geo-tab') || 'countries'
      tabs.forEach(function (t) {
        t.classList.toggle('on', t === btn)
      })
      panes.forEach(function (p) {
        p.hidden = p.getAttribute('data-geo-pane') !== want
      })
      applyFilter()
    })
  })

  if (search) {
    search.addEventListener('input', applyFilter)
    search.addEventListener('search', applyFilter)
  }

  return applyFilter
}

export function initOverview(section: HTMLElement, data: DashboardPayload | null): void {
  void data

  // 0. Live polling subscription (E11): smoothly updates Live Seats KPI without page reload
  if (!ovLiveBound) {
    ovLiveBound = true
    window.addEventListener('metis:live', function (ev) {
      var snap = (ev as CustomEvent<LiveSnapshotLike>).detail
      if (!snap || typeof snap.liveSeats !== 'number') return
      var ovSec = document.querySelector<HTMLElement>('[data-page="overview"]')
      if (!ovSec) return
      var liveEl = ovSec.querySelector<HTMLElement>('[data-live-kpi="liveSeats"]')
      if (liveEl) liveEl.textContent = String(snap.liveSeats)
    })
  }

  // 0b. First-Run Admin Setup Checklist dismiss state (E12)
  var checklist = section.querySelector<HTMLElement>('[data-setup-checklist]')
  if (checklist) {
    try {
      if (localStorage.getItem(CHECKLIST_DISMISS_KEY) === '1') checklist.hidden = true
    } catch {
      /* ignore storage errors */
    }
    var dismissBtn = checklist.querySelector<HTMLElement>('[data-checklist-dismiss]')
    if (dismissBtn && !dismissBtn.dataset.bound) {
      dismissBtn.dataset.bound = '1'
      dismissBtn.addEventListener('click', function () {
        checklist!.hidden = true
        try {
          localStorage.setItem(CHECKLIST_DISMISS_KEY, '1')
        } catch {
          /* ignore */
        }
      })
    }
  }

  // 1. Devices / OS tabs
  var devTabs = section.querySelectorAll<HTMLElement>('[data-device-tab]')
  var devPanes = section.querySelectorAll<HTMLElement>('[data-device-pane]')
  devTabs.forEach(function (btn) {
    btn.addEventListener('click', function () {
      var want = btn.getAttribute('data-device-tab') || 'devices'
      devTabs.forEach(function (t) {
        t.classList.toggle('on', t === btn)
      })
      devPanes.forEach(function (p) {
        p.hidden = p.getAttribute('data-device-pane') !== want
      })
    })
  })

  // 2. Search devices and search events
  section.querySelectorAll<HTMLInputElement>('[data-list-search]').forEach(function (input) {
    var kind = input.getAttribute('data-list-search') || ''
    var card = input.closest('.card')
    if (!card) return
    var apply = function (): void {
      var q = input.value.trim().toLowerCase()
      card!.querySelectorAll<HTMLElement>('.vol-row[data-q]').forEach(function (row) {
        var hay = (row.getAttribute('data-q') || '').toLowerCase()
        row.hidden = Boolean(q) && hay.indexOf(q) < 0
      })
    }
    if (kind === 'devices' || kind === 'events') {
      input.addEventListener('input', apply)
      input.addEventListener('search', apply)
    }
  })

  // 3. Places tabs + search + interactive Users Map
  var geoCorner = section.querySelector<HTMLElement>('[data-geo-corner]')
  if (!geoCorner) return
  var selectedIso = ''
  var clearBtn = geoCorner.querySelector<HTMLElement>('[data-geo-clear-filter]')
  var applyGeoFilter = wireGeoTabsAndSearch(geoCorner, function () {
    return selectedIso
  })

  var syncSelection = function (nextIso: string): void {
    selectedIso = selectedIso === nextIso ? '' : nextIso
    geoCorner!.querySelectorAll<SVGElement>('.corner-map-svg path[data-iso]').forEach(function (p) {
      var iso = (p.getAttribute('data-iso') || '').toUpperCase()
      p.classList.toggle('is-selected', Boolean(selectedIso) && iso === selectedIso)
    })
    if (clearBtn) clearBtn.hidden = !selectedIso
    applyGeoFilter()
  }

  if (clearBtn) {
    clearBtn.addEventListener('click', function () {
      syncSelection('')
    })
  }

  // Hover tooltips + click-to-filter on user pins
  geoCorner.querySelectorAll<SVGElement>('[data-user-pin]').forEach(function (pin) {
    var city = pin.getAttribute('data-city') || ''
    var country = pin.getAttribute('data-country') || ''
    var count = pin.getAttribute('data-count') || '0'
    var iso = (pin.getAttribute('data-iso') || '').toUpperCase()
    var label = city && city !== country ? city + ', ' + country : country || city
    var noun = count === '1' ? 'device' : 'devices'
    var tipText = label + ' · ' + count + ' ' + noun
    pin.addEventListener('mousemove', function (ev) {
      showOverviewTooltip(tipText, ev as MouseEvent)
    })
    pin.addEventListener('pointerdown', function (ev) {
      if ((ev as PointerEvent).pointerType !== 'mouse') showOverviewTooltip(tipText, ev as MouseEvent)
    })
    pin.addEventListener('mouseleave', hideOverviewTooltip)
    pin.addEventListener('blur', hideOverviewTooltip)
    pin.addEventListener('click', function () {
      if (iso) syncSelection(iso)
    })
  })

  // Hover tooltips + click-to-filter on active country fills and centroid hit pins
  geoCorner
    .querySelectorAll<SVGElement>('.corner-map-svg path[data-iso][data-count], .corner-map-svg [data-pin]')
    .forEach(function (el) {
      var country = el.getAttribute('data-country') || el.getAttribute('data-iso') || ''
      var count = el.getAttribute('data-count') || '0'
      var iso = (el.getAttribute('data-iso') || '').toUpperCase()
      var noun = count === '1' ? 'device' : 'devices'
      var tipText = country + ' · ' + count + ' ' + noun
      el.addEventListener('mousemove', function (ev) {
        showOverviewTooltip(tipText, ev as MouseEvent)
      })
      el.addEventListener('pointerdown', function (ev) {
        if ((ev as PointerEvent).pointerType !== 'mouse') showOverviewTooltip(tipText, ev as MouseEvent)
      })
      el.addEventListener('mouseleave', hideOverviewTooltip)
      el.addEventListener('blur', hideOverviewTooltip)
      el.addEventListener('click', function () {
        if (iso) syncSelection(iso)
      })
    })
}
