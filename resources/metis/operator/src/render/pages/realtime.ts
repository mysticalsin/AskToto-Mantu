/**
 * Realtime page (plan 6.3). Moved out of operator/src/ui.ts (plan P0.4) unchanged in behaviour.
 * Only the inline `style=` attributes became classes (operator/src/spa/css-pages-shared.ts) and
 * the page now opens with pageHeader().
 */
import { bklitLiveLineChart } from '../../bklit-charts'
import { shoeyWorld } from '../../charts'
import type { ConsoleEvent, DashboardPayload, ProfileRow } from '../../dashboard'
import { looksLikeSecret } from '../../redact'
import { formatAvgDuration, geoCountryRollup } from '../../realtime-geo'
import { isFreshLiveEvent, resolveMapTheme } from '../../theme-preference'
import { esc, pageHeader, relativeTime as ago, type RenderCtx } from '../index'
import { field, geoBar, kpiCard, MISSING } from './_shared'

function renderPeopleStrip(rows: ProfileRow[], liveCount: number): string {
  if (!rows.length) {
    return '<div class="empty">No seats yet. A heartbeat records region from sign-in and lands here.</div>'
  }
  const body = rows
    .map((r) => {
      return `<div class="people-row" data-people-row data-live="${r.live ? '1' : '0'}" data-city="${esc(r.city || '')}">
        ${r.live ? '<span class="pill up">live</span>' : '<span class="muted">idle</span>'}
        <span class="who">${field(r.hostname)}</span>
        <span class="muted">${field(r.email)}</span>
        <span>${field(r.city)}</span>
        <span class="muted">${esc(r.device)}</span>
        <span>${field(r.license)}</span>
      </div>`
    })
    .join('')
  const hint = liveCount
    ? `${liveCount} live · heartbeat &lt; 2 min`
    : 'No heartbeat in the last two minutes. Showing last-seen seats with city.'
  return `<div class="sub muted pad-b8">${hint}</div>${body}`
}

function renderEvents(events: ConsoleEvent[], now: number): string {
  if (!events.length) return '<div class="empty">No events yet.</div>'
  return events
    .map((e) => {
      const name = looksLikeSecret(e.name) ? 'event' : e.name
      const chips = e.chips
        .filter((c) => !looksLikeSecret(c.key) && !looksLikeSecret(c.value))
        .map((c) => `<span class="chip">${esc(c.key)} ${esc(c.value)}</span>`)
        .join('')
      const profile = e.hostname || e.email || MISSING
      return `<div class="rt-row" data-event="${esc(e.id)}">
        <div class="event-name">${esc(name)}</div>
        <div class="event-profile">${field(profile === MISSING ? null : profile)}</div>
        <div class="event-chips">${chips}</div>
        <div class="ago">${esc(ago(e.ts, now))}</div>
      </div>`
    })
    .join('')
}

function renderWorldMap(data: DashboardPayload, theme: 'light' | 'dark' | 'system'): string {
  // SSR land: dark for dark + system (never flash light land on a Dark card). Client
  // paintRealtimeMapTheme still honors prefers-color-scheme when data-map-theme=system.
  const mapTheme = resolveMapTheme(theme)
  const mapThemeAttr = theme === 'system' ? 'system' : mapTheme
  return `<article class="card rt-world" data-world-map data-map-theme="${mapThemeAttr}">
    <div class="kpi-top"><p class="eyebrow">WorldMap</p><span class="live" data-world-live>LIVE ${data.roi.liveSeats}</span></div>
    <div id="map-root" data-geo-widget data-map-theme="${mapThemeAttr}">${shoeyWorld(data.map.countries, data.map.dots, mapTheme)}</div>
  </article>`
}

/** Fresh heartbeats and asks for the LIVE EVENTS strip only. Stale rows stay on Events. */
export function liveStripEvents(events: ConsoleEvent[], now: number): ConsoleEvent[] {
  return events.filter((e) => isFreshLiveEvent(e.ts, now)).slice(0, 30)
}

function renderRealtimeGeo(data: DashboardPayload): string {
  const cities = data.geo
  const regions = data.geoRegions
  const countries = geoCountryRollup(cities)
  const maxCity = Math.max(1, ...cities.map((r) => r.count))
  const maxRegion = Math.max(1, ...regions.map((r) => r.count))
  const maxCountry = Math.max(1, ...countries.map((r) => r.count))
  const cityRows = cities
    .map(
      (r) =>
        `<tr data-geo-city="${esc(r.city)}" data-q="${esc(`${r.city} ${r.country}`.toLowerCase())}"><td>${geoBar(r.count, maxCity)}<span class="geo-label">${esc(r.city)}</span></td><td class="muted">${esc(r.country)}</td><td>${r.count}</td><td class="muted">${r.unique_sessions}</td><td class="muted">${formatAvgDuration(r.avg_duration)}</td></tr>`
    )
    .join('')
  const regionRows = regions
    .map(
      (r) =>
        `<tr data-q="${esc(`${r.region} ${r.country}`.toLowerCase())}"><td>${geoBar(r.count, maxRegion)}<span class="geo-label">${esc(r.region)}</span></td><td class="muted">${esc(r.country)}</td><td>${r.count}</td><td class="muted">${r.unique_sessions}</td><td class="muted">${formatAvgDuration(r.avg_duration)}</td></tr>`
    )
    .join('')
  const countryRows = countries
    .map(
      (r) =>
        `<tr data-q="${esc(r.country.toLowerCase())}"><td>${geoBar(r.count, maxCountry)}<span class="geo-label">${esc(r.country)}</span></td><td>${r.count}</td><td class="muted">${r.unique_sessions}</td><td class="muted">${formatAvgDuration(r.avg_duration)}</td></tr>`
    )
    .join('')
  return `<article class="card" data-realtime-geo>
    <p class="eyebrow">GeoTable</p>
    <div class="tabs" data-geo-tabs="realtime">
      <button class="tab on" data-geo-tab="cities" type="button">City</button>
      <button class="tab" data-geo-tab="regions" type="button">Regions</button>
      <button class="tab" data-geo-tab="countries" type="button">Country</button>
    </div>
    <input class="search-bar" data-geo-search type="search" placeholder="Search cities…" autocomplete="off">
    <div class="geo-live">
      <div data-geo-pane="cities">
        ${
          cityRows
            ? `<table data-geo-table="realtime"><thead><tr><th>City</th><th>Country</th><th>Count</th><th>Sessions</th><th>Avg</th></tr></thead><tbody>${cityRows}</tbody></table>`
            : '<div class="empty">No city geo on live heartbeats yet.</div>'
        }
      </div>
      <div data-geo-pane="regions" hidden>
        ${
          regionRows
            ? `<table data-geo-table="regions"><thead><tr><th>Region</th><th>Country</th><th>Count</th><th>Sessions</th><th>Avg</th></tr></thead><tbody>${regionRows}</tbody></table>`
            : '<div class="empty">No region yet. Next heartbeat records region from sign-in.</div>'
        }
      </div>
      <div data-geo-pane="countries" hidden>
        ${
          countryRows
            ? `<table data-geo-table="countries"><thead><tr><th>Country</th><th>Count</th><th>Sessions</th><th>Avg</th></tr></thead><tbody>${countryRows}</tbody></table>`
            : '<div class="empty">No country geo yet.</div>'
        }
      </div>
    </div>
  </article>`
}

export function renderRealtime(data: DashboardPayload, ctx: RenderCtx): string {
  const k = data.kpis
  const liveSeats = data.profiles.filter((p) => p.live)
  const freshEvents = liveStripEvents(data.events, data.now)
  const liveEventsBody = freshEvents.length
    ? `<div id="rt-stream">${renderEvents(freshEvents, data.now)}</div>`
    : '<div class="empty">No live events in the last 30 min. A fresh heartbeat lands here.</div>'
  return `${pageHeader({
    title: 'Realtime',
    subtitle: 'Live seats, the world map and events, refreshed every 5 seconds.',
    action: `<span class="ov-updated-pill" data-live-updated>Live</span>`
  })}
    ${renderWorldMap(data, ctx.theme)}
    <div class="rt-live" data-rt-live-strip>
      ${kpiCard({ title: 'Seats 30m', value: String(data.roi.seats30m), sub: 'unique seats last 30 min', spark: bklitLiveLineChart(k.liveSeries, { id: 'rt-live', unitLabel: 'heartbeats', ariaLabel: 'Live seat telemetry stream' }), liveKey: 'seats30m' })}
      ${kpiCard({ title: 'Live', value: String(data.roi.liveSeats), sub: 'seats online now · heartbeat < 2 min', pill: '<span class="live">live</span>', spark: '', liveKey: 'liveSeats' })}
      <article class="card activity-feed pad-b10" data-live-feed>
        <p class="eyebrow" data-live-events-heading>Live events · ${freshEvents.length}</p>
        ${liveEventsBody}
      </article>
    </div>
    ${renderRealtimeGeo(data)}
    <article class="card pad-b10" data-live-presence>
      <p class="eyebrow">People · ${data.profiles.length} seats${liveSeats.length ? ` · ${liveSeats.length} live` : ''}</p>
      ${
        data.profiles.length
          ? renderPeopleStrip(data.profiles, liveSeats.length)
          : '<div class="empty">No seats yet. Heartbeat records region from sign-in.</div>'
      }
    </article>`
}
