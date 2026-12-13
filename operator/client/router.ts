/**
 * Hash router. Keeps `#id` in the URL in sync with the visible `[data-page]` panel, the `on`
 * class on the matching `[data-nav]` link, and which of the rail's three primary-action
 * variants is visible. `route` is exposed as `window.route` so pages and tests can drive
 * navigation directly.
 */
import { paintShoeyMap } from './map'
import { initRealtimeMap, paintRealtimeMapTheme } from './realtime-map'
import { applyEventsFilter } from './filters'

/** Mirrors operator/src/render/shell.ts's `railActionFor()` exactly (plan P0.4: "the rail shows
 * the right ... primary action"). First paint can only ever render the 'overview' variant set
 * visible (a URL fragment never reaches the Worker), so this runs on every route change to fix
 * it up for the actual page, including the very first one. */
function railActionFor(page: string): 'generate' | 'connector' | 'search' {
  if (page === 'overview' || page === 'licenses') return 'generate'
  if (page === 'connectors') return 'connector'
  return 'search'
}

export const titles: Record<string, string> = {
  overview: 'Overview',
  impact: 'Impact & ExCom',
  realtime: 'Realtime',
  events: 'Events',
  sessions: 'Sessions',
  licenses: 'Licenses',
  groups: 'Groups',
  notifications: 'Notifications',
  keys: 'Keys',
  connectors: 'Connectors',
  models: 'Models',
  brain: 'Brain privacy',
  audit: 'Audit',
  settings: 'Settings',
  feedback: 'Feedback',
  map: 'Realtime'
}

export function route(to?: string): void {
  var isViewer =
    typeof document !== 'undefined' &&
    document.body &&
    typeof document.body.getAttribute === 'function' &&
    document.body.getAttribute('data-role') === 'viewer'
  if (typeof to === 'string') {
    var next = to
    if (next.charAt(0) === '#') next = next.slice(1)
    if (next.charAt(0) === '/') next = next.slice(1)
    var qPos = next.indexOf('?')
    var nextBase = qPos >= 0 ? next.slice(0, qPos) : next
    var nextQuery = qPos >= 0 ? next.slice(qPos) : ''
    if (!nextBase) nextBase = isViewer ? 'impact' : 'overview'
    if (isViewer) nextBase = 'impact'
    if (titles[nextBase] || nextBase === 'map') {
      var want = '#' + nextBase + nextQuery
      if (location.hash !== want) location.hash = want
    }
  }
  var rawFull = (location.hash || (isViewer ? '#impact' : '#overview')).replace('#', '')
  var raw = rawFull.split('?')[0]
  var requested = isViewer ? 'impact' : titles[raw] ? raw : 'overview'
  var id = requested === 'map' ? 'realtime' : requested
  if (id === 'feedback') {
    var feedbackPresent = false
    document.querySelectorAll<HTMLElement>('[data-page]').forEach(function (p) {
      if (p.getAttribute('data-page') === 'feedback') feedbackPresent = true
    })
    if (!feedbackPresent) {
      // Preserve `#feedback` hash during initial async mount so mountFeedbackInbox() reveals it on arrival.
      id = 'overview'
      requested = 'overview'
    }
  }
  document.querySelectorAll<HTMLElement>('[data-page]').forEach(function (p) {
    p.hidden = p.getAttribute('data-page') !== id
  })
  var navOn = requested === 'map' ? 'realtime' : requested
  document.querySelectorAll<HTMLElement>('[data-nav]').forEach(function (a) {
    a.classList.toggle('on', a.getAttribute('data-nav') === navOn)
  })
  var wantAction = railActionFor(navOn)
  document.querySelectorAll<HTMLElement>('[data-rail-action]').forEach(function (el) {
    el.hidden = el.getAttribute('data-rail-action') !== wantAction
  })
  var t = document.getElementById('page-title')
  if (t) t.textContent = titles[id]
  if (id === 'realtime') {
    initRealtimeMap()
    paintRealtimeMapTheme()
  } else if (id === 'overview') {
    // Overview corner choropleth is not #map-root. paintShoeyMap no-ops when Realtime
    // Mission Control svg.rt-map-svg owns #map-root (see client/map.ts).
    paintShoeyMap()
  }
  if (id === 'events') applyEventsFilter()
  if (id !== 'impact' && document.body && document.body.classList) {
    document.body.classList.remove('excom-present')
  }
}

/** Wires the hash router: initial pathname-to-hash redirect, hashchange listener, first route. */
export function initRouter(): void {
  ;(window as any).route = route
  window.addEventListener('hashchange', function () {
    route()
  })
  if (!location.hash) {
    var path = location.pathname.replace(/^\//, '')
    if (path && titles[path]) location.hash = '#' + path
  }
  route()
}
