/**
 * Realtime page client init. Binds Mission Control map zoom/pan, theme paint, and the
 * Realtime GeoTable tabs (City / Regions / Country) + search box on first paint and rerender().
 */
import type { DashboardPayload } from '../../src/dashboard'
import type { LiveSnapshotLike } from '../../src/spa/live-client'
import { initGeoCountryFilter } from '../map'
import { initRealtimeMap, paintRealtimeMapTheme } from '../realtime-map'

let rtLiveBound = false

export function initRealtime(section: HTMLElement, data: DashboardPayload | null): void {
  void data
  if (!rtLiveBound) {
    rtLiveBound = true
    window.addEventListener('metis:live', function (ev) {
      var snap = (ev as CustomEvent<LiveSnapshotLike>).detail
      if (!snap) return
      var rtSec = document.querySelector<HTMLElement>('[data-page="realtime"]')
      if (!rtSec) return
      if (typeof snap.liveSeats === 'number') {
        var liveEl = rtSec.querySelector<HTMLElement>('[data-live-kpi="liveSeats"]')
        if (liveEl) liveEl.textContent = String(snap.liveSeats)
      }
      if (typeof snap.seats30m === 'number') {
        var s30 = rtSec.querySelector<HTMLElement>('[data-live-kpi="seats30m"]')
        if (s30) s30.textContent = String(snap.seats30m)
      }
      if (Array.isArray(snap.events)) {
        var head = rtSec.querySelector<HTMLElement>('[data-live-events-heading]')
        if (head) head.textContent = 'Live events · ' + snap.events.length
      }
    })
  }
  initRealtimeMap()
  paintRealtimeMapTheme()
  initGeoCountryFilter()

  var geoCard = section.querySelector<HTMLElement>('[data-realtime-geo]')
  if (!geoCard) return
  var tabs = geoCard.querySelectorAll<HTMLElement>('[data-geo-tab]')
  var panes = geoCard.querySelectorAll<HTMLElement>('[data-geo-pane]')
  var search = geoCard.querySelector<HTMLInputElement>('[data-geo-search]')

  var applySearch = function (): void {
    var q = (search ? search.value : '').trim().toLowerCase()
    geoCard!.querySelectorAll<HTMLElement>('[data-geo-pane] tbody tr[data-q]').forEach(function (row) {
      var hay = (row.getAttribute('data-q') || '').toLowerCase()
      row.hidden = Boolean(q) && hay.indexOf(q) < 0
    })
  }

  tabs.forEach(function (btn) {
    btn.addEventListener('click', function () {
      var want = btn.getAttribute('data-geo-tab') || 'cities'
      tabs.forEach(function (t) {
        t.classList.toggle('on', t === btn)
      })
      panes.forEach(function (p) {
        p.hidden = p.getAttribute('data-geo-pane') !== want
      })
      applySearch()
    })
  })

  if (search) {
    search.addEventListener('input', applySearch)
    search.addEventListener('search', applySearch)
  }
}
