/**
 * Realtime map client wiring. Overview keeps paintShoeyMap for choropleth/shoey-world.
 * Realtime uses renderRealtimeMapSvg (#map-root [data-map-root]) + attachMapInteraction.
 */
import { attachMapInteraction, type MapInteractionHandle } from '../src/world/map-dom'
import { MAP_DIMENSIONS } from '../src/world/mercator'
import { MAP_THEME } from '../src/world/map'

var handle: MapInteractionHandle | null = null
var tooltipEl: HTMLDivElement | null = null

function ensureTooltip(): HTMLDivElement {
  if (tooltipEl && document.body.contains(tooltipEl)) return tooltipEl
  tooltipEl = document.createElement('div')
  tooltipEl.className = 'rt-map-tooltip'
  tooltipEl.setAttribute('role', 'tooltip')
  tooltipEl.hidden = true
  document.body.appendChild(tooltipEl)
  return tooltipEl
}

function showPinTooltip(pin: HTMLElement, ev: MouseEvent): void {
  var tip = ensureTooltip()
  var country = pin.getAttribute('data-country') || ''
  var city = pin.getAttribute('data-city') || ''
  var seats = pin.getAttribute('data-seats') || '0'
  var places = city || country
  tip.textContent = country && city && city !== country
    ? country + ' · ' + seats + ' devices · ' + places
    : (city || country) + ' · ' + seats + ' devices'
  tip.hidden = false
  tip.style.left = Math.round(ev.clientX + 12) + 'px'
  tip.style.top = Math.round(ev.clientY + 12) + 'px'
}

function hidePinTooltip(): void {
  if (tooltipEl) tooltipEl.hidden = true
}

/** Bind zoom/pan + pin tooltips for the current Realtime map. Safe to call after each reinit. */
export function initRealtimeMap(): void {
  var root = document.getElementById('map-root')
  if (!root) return
  var mapRoot = root.querySelector('[data-map-root]') || root
  if (handle) {
    handle.destroy()
    handle = null
  }
  handle = attachMapInteraction(mapRoot, {
    width: MAP_DIMENSIONS['1152'].width,
    height: MAP_DIMENSIONS['1152'].height
  })
  root.querySelectorAll<HTMLElement>('[data-pin]').forEach(function (pin) {
    pin.addEventListener('mousemove', function (ev) {
      showPinTooltip(pin, ev as MouseEvent)
    })
    pin.addEventListener('mouseleave', hidePinTooltip)
    pin.addEventListener('blur', hidePinTooltip)
  })
}

/** Theme restyle for realtime ocean/land/grid/labels without swapping SVG. */
export function paintRealtimeMapTheme(): void {
  var root = document.getElementById('map-root')
  if (!root) return
  if (!root.querySelector('svg.rt-map-svg')) return
  var mapThemeAttr = root.getAttribute('data-map-theme') || ''
  var docTheme = document.documentElement.getAttribute('data-theme')
  var prefersDark =
    !window.matchMedia || window.matchMedia('(prefers-color-scheme: dark)').matches
  var dark = true
  if (docTheme === 'light' || mapThemeAttr === 'light') dark = false
  else if (docTheme === 'dark' || mapThemeAttr === 'dark') dark = true
  else dark = prefersDark // system / unset: follow OS, default dark when unknown
  // One palette, shared with the server renderer. These were hardcoded here and drifted from
  // src/world/map.ts, which is how light land ended up invisible at 1.06:1 against the ocean.
  var palette = MAP_THEME[dark ? 'dark' : 'light']
  var land = palette.land
  var stroke = palette.landStroke
  var ocean = palette.ocean
  var grid = palette.grid
  var label = palette.label
  var pillBg = palette.pillBg
  var pillBorder = palette.pillBorder
  var pillFg = palette.pillFg
  root.querySelectorAll<SVGRectElement>('rect.world-ocean').forEach(function (r) {
    r.setAttribute('fill', ocean)
  })
  root.querySelectorAll<SVGLineElement>('line.rt-map-grid').forEach(function (l) {
    l.setAttribute('stroke', grid)
  })
  root.querySelectorAll<SVGPathElement>('path.world-land').forEach(function (p) {
    p.setAttribute('fill', land)
    p.setAttribute('stroke', stroke)
    p.setAttribute('stroke-width', '0.5')
  })
  root.querySelectorAll<SVGTextElement>('text.rt-pin-label').forEach(function (t) {
    t.setAttribute('fill', label)
  })
  root.querySelectorAll<HTMLElement>('.rt-country-pill').forEach(function (el) {
    el.style.background = pillBg
    el.style.borderColor = pillBorder
    el.style.color = pillFg
  })
  var svg = root.querySelector('svg.rt-map-svg')
  if (svg) svg.setAttribute('data-map-theme', dark ? 'dark' : 'light')
}
