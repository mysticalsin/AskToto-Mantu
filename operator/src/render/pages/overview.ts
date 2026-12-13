/**
 * Overview page (plan 6.2). Moved out of operator/src/ui.ts (plan P0.4) unchanged in behaviour:
 * same data, same data-* hooks the client (operator/client/filters.ts, actions.ts) already
 * queries. Only the inline `style=` attributes became classes (operator/src/spa/
 * css-pages-shared.ts) and the page now opens with pageHeader() (plan law 6: one sentence under
 * every title).
 */
import { bklitLiveLineChart } from '../../bklit-charts'
import { choroplethMini } from '../../charts'
import type { ConsoleEvent, DashboardPayload, ProfileRow } from '../../dashboard'
import { looksLikeSecret } from '../../redact'
import { formatAvgDuration, geoCountryRollup } from '../../realtime-geo'
import { esc, mantuMarkSvg, pageHeader, relativeTime as ago, type RenderCtx } from '../index'
import { approvalPill, field, geoBar, kpiCard, MISSING, percentBar, renderAnomaliesStrip } from './_shared'

function renderLicenseGenerateForm(): string {
  return `<form class="key-form license-gen" data-license-generate method="post" action="/v1/admin/licenses/generate" autocomplete="off">
      <p class="sub muted">Pick how long it stays active. Paste the one-time code into Métis → Settings → Operator → Operator license. Shown once; key ending only after that.</p>
      <div class="row">
        <label>Active for
          <select name="days" required>
            <option value="1">1 day</option>
            <option value="7">7 days</option>
            <option value="30" selected>30 days</option>
            <option value="90">90 days</option>
            <option value="365">1 year</option>
          </select>
        </label>
        <button class="primary" type="submit">Generate license</button>
      </div>
    </form>
    <div class="license-once" hidden data-license-once>
      <p class="sub">Copy this one-time code now. It will not be shown again.</p>
      <input data-license-once-value readonly spellcheck="false" />
      <button type="button" class="primary" data-license-once-copy>Copy</button>
    </div>`
}

function renderInstallWorks(data: DashboardPayload): string {
  const pending = data.licenses.rows.filter((r) => r.approval !== 'approved')
  const shownPending = pending.slice(0, 5)
  const vaulted = data.keys.vault.some((v) => v.status === 'active')
  const approved = data.roi.approved
  const seats = data.profiles.length
  const body = shownPending.length
    ? `<table data-pending-seats><thead><tr><th>Computer</th><th>SSO email</th><th>License</th><th>Approval</th><th></th></tr></thead><tbody>${shownPending
        .map((r) => {
          const id = esc(r.device)
          return `<tr data-device="${id}" data-approval="${esc(r.approval)}">
            <td>${field(r.hostname)}</td>
            <td>${field(r.email)}</td>
            <td>${field(r.license)}</td>
            <td>${approvalPill(r.approval)}</td>
            <td>${
              r.approval === 'approved'
                ? ''
                : `<button class="primary" type="button" data-license-approve="${id}">Approve</button> <button class="tool" type="button" data-seat-delete="${id}">Remove</button>`
            }</td>
          </tr>`
        })
        .join('')}</tbody></table>${
        pending.length > shownPending.length
          ? `<a class="tool overview-events-link" href="#licenses">Manage all ${pending.length} pending seats in Licenses</a>`
          : ''
      }`
    : '<div class="empty">No seats waiting. A new heartbeat lands pending until the owner approves it.</div>'
  return `<article class="card works" data-install-works>
    <p class="eyebrow">Install → works</p>
    <ol class="works-path">
      <li data-step="checkin" class="${seats ? 'done' : 'need'}"><b>Check in</b><span>Seat checks in</span><small>${seats ? `${seats} real` : 'waiting for heartbeat'}</small></li>
      <li data-step="approve" class="${pending.length ? 'need' : approved ? 'done' : ''}"><b>Approve</b><span>Approve or license</span><small>${pending.length ? `${pending.length} pending` : approved ? `${approved} approved` : 'no seats yet'}</small></li>
      <li data-step="keys" class="${vaulted && approved ? 'done' : 'need'}"><b>Keys</b><span>Platform keys</span><small>${vaulted ? 'vault ready' : 'add a key on Keys'}</small></li>
    </ol>
    ${renderLicenseGenerateForm()}
    ${body}
  </article>`
}

function renderPeopleStrip(rows: ProfileRow[], liveCount: number): string {
  if (!rows.length) {
    return '<div class="empty">No seats yet. A heartbeat records region from sign-in and lands here.</div>'
  }
  const body = rows
    .slice(0, 12)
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

function renderGeoCorner(data: DashboardPayload): string {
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
  const mappedDevices = data.map.countries.reduce((acc, c) => acc + c.devices, 0)
  const mapSummary = mappedDevices
    ? `${data.map.countries.length} ${data.map.countries.length === 1 ? 'country' : 'countries'} · ${cities.length} ${cities.length === 1 ? 'city' : 'cities'} · ${mappedDevices} ${mappedDevices === 1 ? 'user device' : 'user devices'}`
    : 'No mapped seats yet'
  return `<div class="ov-pair" data-geo-corner>
    <article class="card pad-b10">
      <p class="eyebrow">Places</p>
      <div class="tabs" id="geo-tabs">
        <button class="tab on" data-geo-tab="countries" type="button">Countries</button>
        <button class="tab" data-geo-tab="regions" type="button">Regions</button>
        <button class="tab" data-geo-tab="cities" type="button">Cities</button>
      </div>
      <input class="search-bar" data-geo-search type="search" placeholder="Search places…" autocomplete="off">
      <div data-geo-pane="countries">
        ${
          countryRows
            ? `<table data-geo-table="countries"><thead><tr><th>Country</th><th>Seats</th><th>Sess.</th><th>Avg</th></tr></thead><tbody>${countryRows}</tbody></table>`
            : '<div class="empty">No country geo yet.</div>'
        }
      </div>
      <div data-geo-pane="regions" hidden>
        ${
          regionRows
            ? `<table data-geo-table="regions"><thead><tr><th>Region</th><th>Country</th><th>Seats</th><th>Sess.</th><th>Avg</th></tr></thead><tbody>${regionRows}</tbody></table>`
            : '<div class="empty">No region yet. Next heartbeat records region from sign-in.</div>'
        }
      </div>
      <div data-geo-pane="cities" hidden>
        ${
          cityRows
            ? `<table data-geo-table="cities"><thead><tr><th>City</th><th>Country</th><th>Seats</th><th>Sess.</th><th>Avg</th></tr></thead><tbody>${cityRows}</tbody></table>`
            : '<div class="empty">No city location yet. Heartbeats record region from sign-in.</div>'
        }
      </div>
    </article>
    <article class="card geo-map-card" data-geo-widget>
      <div class="geo-map-head">
        <p class="eyebrow">Map</p>
        <div class="geo-map-actions">
          <span class="geo-map-meta">${esc(mapSummary)}</span>
          <button type="button" class="tool geo-map-reset" data-geo-clear-filter hidden>Clear filter</button>
        </div>
      </div>
      ${choroplethMini(data.map.countries, 'stat-choro', data.map.dots)}
      <div class="sub muted geo-map-hint">Hover a user pin or country for counts. Click a country to filter Places.</div>
    </article>
  </div>`
}

function chipVal(chips: { key: string; value: string }[], key: string): string | null {
  const hit = chips.find((c) => c.key === key)
  return hit && !looksLikeSecret(hit.value) ? hit.value : null
}

function portalSpendCard(value: string, provider: string): { value: string; sub: string } {
  if (value === 'not reported') return { value, sub: `${provider} · no usage reported` }
  const [primary, ...detail] = value.split(' · ')
  return {
    value: primary,
    sub: detail.length ? `${provider} · ${detail.join(' · ')}` : `${provider} · price not reported`
  }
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

function renderTopLists(data: DashboardPayload): string {
  const byDevice = new Map<string, number>()
  for (const e of data.events) {
    const id = e.hostname || e.email || chipVal(e.chips, 'device') || ''
    if (!id) continue
    byDevice.set(id, (byDevice.get(id) ?? 0) + 1)
  }
  const devices = data.profiles
    .slice()
    .sort((a, b) => {
      const an = byDevice.get(a.hostname || a.email || a.device) ?? 0
      const bn = byDevice.get(b.hostname || b.email || b.device) ?? 0
      return bn - an || b.lastSeen - a.lastSeen
    })
    .slice(0, 40)
  const kinds = new Map<string, number>()
  for (const e of data.events) {
    const name = looksLikeSecret(e.name) ? 'event' : e.name
    kinds.set(name, (kinds.get(name) ?? 0) + 1)
  }
  const kindRows = [...kinds.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)
  const maxKind = Math.max(1, ...kindRows.map(([, n]) => n))
  const maxDev = Math.max(1, ...devices.map((r) => byDevice.get(r.hostname || r.email || r.device) ?? 0))
  const osRows = data.scale.os.slice(0, 8)
  const maxOs = Math.max(1, ...osRows.map((r) => r.value))
  const deviceBody = devices
    .map((r) => {
      const who = r.hostname || r.email || r.device
      const n = byDevice.get(who) ?? 0
      const pct = n ? Math.max(6, Math.round((n / maxDev) * 100)) : 0
      const q = `${who} ${r.city || ''} ${r.os}`.toLowerCase()
      return `<div class="vol-row" data-toplist-device="${esc(r.device)}" data-q="${esc(q)}">
        ${percentBar(pct, 'vol-bar')}
        <span>${field(who)}</span>
        <span class="muted">${n}</span>
        <span>${r.live ? '<span class="pill up">live</span>' : '<span class="muted">idle</span>'}</span>
      </div>`
    })
    .join('')
  const osBody = osRows
    .map((r) => {
      const pct = Math.max(10, Math.round((r.value / maxOs) * 100))
      return `<div class="vol-row" data-toplist-os="${esc(r.label)}" data-q="${esc(r.label.toLowerCase())}">
        ${percentBar(pct, 'vol-bar')}
        <span>${esc(r.label)}</span>
        <span class="muted">${r.value}</span>
        <span></span>
      </div>`
    })
    .join('')
  const kindBody = kindRows
    .map(([name, n]) => {
      const pct = Math.max(10, Math.round((n / maxKind) * 100))
      return `<div class="vol-row" data-toplist-event="${esc(name)}" data-q="${esc(name.toLowerCase())}">
        ${percentBar(pct, 'vol-bar')}
        <span>${esc(name)}</span>
        <span class="muted">${n}</span>
        <span></span>
      </div>`
    })
    .join('')
  return `<div class="ov-pair" data-overview-toplists>
    <article class="card pad-b10" data-device-card>
      <p class="eyebrow">Devices · ${data.profiles.length} seats</p>
      <div class="tabs" data-device-tabs>
        <button class="tab on" data-device-tab="devices" type="button">Devices</button>
        <button class="tab" data-device-tab="os" type="button">OS</button>
      </div>
      <input class="search-bar" data-list-search="devices" type="search" placeholder="Search devices…" autocomplete="off">
      <div class="vol-head"><span>Device</span><span>Count</span><span>Live</span></div>
      <div data-device-pane="devices">${deviceBody || '<div class="empty">No seats yet.</div>'}</div>
      <div data-device-pane="os" hidden>${osBody || '<div class="empty">No OS mix yet.</div>'}</div>
    </article>
    <article class="card pad-b10">
      <p class="eyebrow">Events</p>
      <input class="search-bar" data-list-search="events" type="search" placeholder="Search events…" autocomplete="off">
      <div class="vol-head"><span></span><span>Count</span><span></span></div>
      ${kindBody || '<div class="empty">No events yet.</div>'}
    </article>
  </div>`
}

function renderSetupChecklist(data: DashboardPayload): string {
  const steps = [
    {
      id: 'groups',
      label: 'Seed Governance Groups',
      done: data.groups.rows.length > 0 && data.groups.missingGovernance.length === 0,
      href: '#groups'
    },
    {
      id: 'enrolment',
      label: 'Configure Enrolment / SSO',
      done: data.enrollment.sso.configured || data.enrollment.tokens.length > 0,
      href: '#settings'
    },
    {
      id: 'vault',
      label: 'Add Vault Key',
      done: data.keys.vault.some((v) => v.status === 'active'),
      href: '#keys'
    },
    {
      id: 'value',
      label: 'Set EUR Value Assumptions',
      done: data.roi.hourlyRate != null,
      href: '#settings'
    },
    {
      id: 'seats',
      label: 'Approve First Seats',
      done: data.roi.approved > 0 || data.roi.licensed > 0,
      href: '#licenses'
    }
  ]
  const doneCount = steps.filter((s) => s.done).length
  if (doneCount === steps.length) return ''
  const items = steps
    .map(
      (s) => `<li class="ov-check-item${s.done ? ' is-done' : ''}" data-setup-step="${s.id}">
        <span class="ov-check-dot" aria-hidden="true">${s.done ? '✓' : ''}</span>
        <a href="${s.href}">${esc(s.label)}</a>
      </li>`
    )
    .join('')
  return `<article class="card ov-checklist" data-setup-checklist>
    <div class="ov-checklist-head">
      <div>
        <p class="eyebrow mg-0">First-Run Admin Setup Checklist</p>
        <span class="sub muted">${doneCount} of ${steps.length} completed</span>
      </div>
      <button type="button" class="tool ov-checklist-dismiss" data-checklist-dismiss>Dismiss</button>
    </div>
    <ol class="ov-checklist-steps">${items}</ol>
  </article>`
}

function renderImpactBanner(data: DashboardPayload): string {
  const imp = data.impact
  if (!imp) return ''
  const osSplit = imp.fleet.osMix.map((o) => `${o.os}: ${o.seats}`).join(' · ')
  const summary = `${imp.adoption.installedUsers} installed · ${imp.adoption.licensedUsers} licensed · ${imp.usage.messagesWindow} msgs (30d)${osSplit ? ` · ${osSplit}` : ''}`
  return `<article class="card ov-impact-strip" data-overview-impact-link>
    <div class="ov-impact-lead">
      <span class="ov-impact-brand" data-mantu-logo>${mantuMarkSvg({ className: 'mantu-mark-svg', label: 'Mantu Group' })}</span>
      <div>
        <p class="eyebrow">Mantu ExCom Impact &amp; Change Management</p>
        <div class="sub">${esc(summary)}</div>
      </div>
    </div>
    <a class="ov-impact-cta" href="#impact">Open Impact &amp; ExCom</a>
  </article>`
}

export function renderOverview(data: DashboardPayload, _ctx: RenderCtx): string {
  const k = data.kpis
  const liveSeats = data.profiles.filter((p) => p.live)
  const portalCf = portalSpendCard(data.roi.portalCf, 'Workers AI DeepSeek')
  const portalDirect = portalSpendCard(data.roi.portalDirect, 'DeepSeek platform')
  const valueHasRate = data.roi.valueMinor != null
  const valueDisplay = valueHasRate ? data.roi.value : 'Not set'
  const valueSubHtml = valueHasRate
    ? esc(data.roi.valueSub)
    : `Set hourly rate in <a href="#settings" class="ov-inline-link">Settings</a>`

  return `${pageHeader({
    title: 'Overview',
    subtitle: "What's happening across the fleet right now.",
    action: `<span class="ov-updated-pill" data-live-updated>Live</span>`
  })}
    ${renderAnomaliesStrip(data.anomalies)}
    ${renderSetupChecklist(data)}
    <div class="kpis glance" data-overview-kpis>
      ${kpiCard({ title: 'Live seats', value: String(data.roi.liveSeats), sub: 'heartbeat < 2 min · real devices', spark: bklitLiveLineChart(k.liveSeries, { id: 'ov-live', unitLabel: 'heartbeats', ariaLabel: 'Live heartbeats over last 24 hours' }), liveKey: 'liveSeats', info: 'Real desktop installations that checked in within the last 2 minutes.' })}
      ${kpiCard({ title: 'Time saved', value: data.roi.timeSaved, sub: data.roi.timeSavedSub, spark: '', info: 'Conservative meeting write-up time saved from captured recaps.' })}
      ${kpiCard({ title: 'Value', value: valueDisplay, sub: data.roi.valueSub, subHtml: valueSubHtml, spark: '', info: `Monetized productivity value in ${data.roi.currency} based on your configured hourly rate.` })}
      ${kpiCard({ title: 'AI Spend', value: data.roi.aiSpend, sub: data.roi.aiSpendSub, spark: '', info: `Estimated 7-day AI provider spend converted to ${data.roi.currency} (1 USD = ${data.roi.fxRateUsed} ${data.roi.currency}).` })}
      ${kpiCard({ title: 'Cloudflare AI', value: portalCf.value, sub: portalCf.sub, spark: '', info: 'Tokens and estimated list cost routed through Cloudflare Workers AI.' })}
      ${kpiCard({ title: 'Direct API', value: portalDirect.value, sub: portalDirect.sub, spark: '', info: 'Tokens and estimated list cost routed directly to external model APIs.' })}
    </div>
    ${renderImpactBanner(data)}
    ${renderTopLists(data)}
    ${renderGeoCorner(data)}
    <article class="card activity-feed pad-b10" data-overview-activity>
      <p class="eyebrow">Activity</p>
      ${
        data.events.length
          ? `<div class="sub muted pad-b6">Seats, heartbeats, asks, recaps. Region from sign-in. Not pageviews.</div>
             <div data-activity-stream>${renderEvents(data.events.slice(0, 10), data.now)}</div>
             <a class="tool overview-events-link" href="#events">Open Events</a>`
          : '<div class="empty">No activity yet. A heartbeat records region from sign-in and lands here.</div>'
      }
    </article>
    <article class="card pad-b10" data-overview-people>
      <p class="eyebrow">${liveSeats.length ? 'Live people' : 'People'}</p>
      ${renderPeopleStrip(liveSeats.length ? liveSeats : data.profiles, liveSeats.length)}
    </article>
    ${renderInstallWorks(data)}`
}
