/**
 * Groups page (governance-driven): organizes Métis seats, tiers, and group-scoped licenses around
 * Mantu's 6 governance functions (Sales, Recruitment, Top Management, IT, Pre-Sales, Delivery)
 * plus any custom groups.
 */
import type { DashboardGroupRow, DashboardPayload } from '../../dashboard'
import { GOVERNANCE_GROUPS } from '../../governance-groups'
import { emptyState, esc, pageHeader, type RenderCtx } from '../index'
import { approvalPill, field, when } from './_shared'

function tierOptions(tiers: DashboardPayload['groups']['tiers'], selected: string): string {
  const list = tiers.length
    ? tiers
    : [
        { id: 'metis', label: 'Métis', entitlements: [] },
        { id: 'metis-light', label: 'Métis Light', entitlements: [] }
      ]
  return list
    .map(
      (t) =>
        `<option value="${esc(t.id)}"${t.id === selected ? ' selected' : ''}>${esc(t.label)} (${esc(t.id)})</option>`
    )
    .join('')
}

function renderKpiStrip(data: DashboardPayload): string {
  const { totals } = data.groups
  return `<section class="gov-kpis" aria-label="Governance summary">
    <div class="gov-kpi">
      <span class="eyebrow">Governance groups</span>
      <strong class="gov-kpi-val">${totals.governanceCount}<span class="muted"> / ${totals.governanceExpected}</span></strong>
      <span class="sub muted">Sales, Recruitment, Top Mgmt, IT, Pre-Sales, Delivery</span>
    </div>
    <div class="gov-kpi">
      <span class="eyebrow">Assigned members</span>
      <strong class="gov-kpi-val">${totals.members}</strong>
      <span class="sub muted">Verified emails &amp; device IDs</span>
    </div>
    <div class="gov-kpi">
      <span class="eyebrow">Live seats in groups</span>
      <strong class="gov-kpi-val">${totals.seatsLive}</strong>
      <span class="sub muted">${totals.seatsAssigned} valid seat${totals.seatsAssigned === 1 ? '' : 's'} mapped</span>
    </div>
    <div class="gov-kpi">
      <span class="eyebrow">Unassigned valid seats</span>
      <strong class="gov-kpi-val">${totals.unassignedSeats}</strong>
      <span class="sub muted">${totals.unassignedSeats > 0 ? 'Ready for governance assignment' : 'All valid seats classified'}</span>
    </div>
  </section>`
}

function renderCreateForm(tiers: DashboardPayload['groups']['tiers']): string {
  return `<article class="card pad-b10" data-group-create-panel hidden>
    <p class="eyebrow">Create custom group</p>
    <form class="gov-create-form" data-group-create-form autocomplete="off">
      <div class="row">
        <label>Group name
          <input name="name" required minlength="2" maxlength="60" placeholder="e.g. Finance or Legal" />
        </label>
        <label>Tier
          <select name="tier" required>${tierOptions(tiers, 'metis')}</select>
        </label>
      </div>
      <div class="row">
        <label class="gov-grow">Governance scope / notes
          <input name="notes" maxlength="500" placeholder="What teams, policies, or connectors belong in this group?" />
        </label>
        <button class="primary" type="submit">Create group</button>
        <button class="tool" type="button" data-group-create-cancel>Cancel</button>
      </div>
    </form>
  </article>`
}

function renderGroupCard(group: DashboardGroupRow, tiers: DashboardPayload['groups']['tiers']): string {
  const id = esc(group.id)
  const membersHtml = group.members.length
    ? `<ul class="gov-members" data-group-members="${id}">${group.members
        .map(
          (m) => `<li class="gov-chip">
            <span class="gov-chip-kind">${esc(m.kind)}</span>
            <span class="gov-chip-val">${esc(m.member)}</span>
            <button type="button" class="gov-chip-rm" title="Remove member" aria-label="Remove ${esc(m.member)}" data-group-member-remove="${id}" data-member="${esc(m.member)}">&times;</button>
          </li>`
        )
        .join('')}</ul>`
    : `<p class="sub muted gov-empty-members">No members assigned yet. Add an @mantu.com email or valid device ID below.</p>`

  return `<article class="card gov-card" data-group-card="${id}" data-group-name="${esc(group.name)}" data-group-tier="${esc(group.tier)}" data-governance="${group.governance ? '1' : '0'}">
    <div class="gov-card-head">
      <div>
        <div class="gov-title-row">
          <h3 class="gov-title">${esc(group.name)}</h3>
          <span class="pill${group.governance ? ' up' : ''}">${esc(group.pillar)}</span>
        </div>
        ${group.notes ? `<p class="sub muted gov-notes">${esc(group.notes)}</p>` : ''}
      </div>
      <label class="gov-tier-wrap">
        <span class="sr-only">Tier for ${esc(group.name)}</span>
        <select class="gov-tier-select" data-group-tier="${id}" aria-label="Tier for ${esc(group.name)}">
          ${tierOptions(tiers, group.tier)}
        </select>
      </label>
    </div>

    <div class="gov-stats">
      <div class="gov-stat"><span>Members</span><strong>${group.memberCount}</strong></div>
      <div class="gov-stat"><span>Valid seats</span><strong>${group.seatsTotal}</strong></div>
      <div class="gov-stat"><span>Live now</span><strong>${group.seatsLive}</strong></div>
      <div class="gov-stat"><span>Active licenses</span><strong>${group.licensesActive}<span class="muted">/${group.licensesIssued}</span></strong></div>
    </div>

    ${membersHtml}

    <form class="gov-add-form" data-group-member-add="${id}" autocomplete="off">
      <input name="member" required placeholder="name@mantu.com or device ID" aria-label="Add member to ${esc(group.name)}" />
      <button class="tool" type="submit">Add</button>
      <button class="tool" type="button" data-group-license-gen="${id}" title="Generate a 90-day group license">Issue license</button>
    </form>

    <div class="license-once gov-once" hidden data-group-once="${id}">
      <p class="sub">Copy once for ${esc(group.name)}:</p>
      <input data-group-once-val="${id}" readonly spellcheck="false" />
      <button type="button" class="primary" data-group-once-copy="${id}">Copy</button>
    </div>

    <div class="gov-foot muted">
      <span>${group.lastActiveAt ? `Last active ${esc(when(group.lastActiveAt))}` : 'No live heartbeat yet'}</span>
      ${!group.governance ? `<button type="button" class="gov-del-link" data-group-delete="${id}">Delete</button>` : '<span>Mantu Governance</span>'}
    </div>
  </article>`
}

function renderUnassignedSeats(data: DashboardPayload): string {
  const { unassignedSeats, rows } = data.groups
  if (!unassignedSeats.length) return ''
  const groupOpts = rows.map((g) => `<option value="${esc(g.id)}">${esc(g.name)}</option>`).join('')
  const body = unassignedSeats
    .map((s) => {
      const id = esc(s.device)
      const assignControl = rows.length
        ? `<div class="gov-assign-row">
            <select data-assign-group-for="${id}" aria-label="Governance group for ${esc(s.hostname || s.device)}">${groupOpts}</select>
            <button type="button" class="primary" data-assign-seat="${id}" data-assign-email="${esc(s.email || '')}">Assign</button>
          </div>`
        : '<span class="muted">Seed governance groups first</span>'
      return `<tr data-unassigned-seat="${id}">
        <td>${field(s.hostname)}</td>
        <td>${field(s.email)}</td>
        <td class="muted">${esc(s.os)} · ${esc(s.appVersion || 'unknown')}</td>
        <td>${approvalPill(s.approval)}${s.live ? ' <span class="pill up">live</span>' : ''}</td>
        <td>${assignControl}</td>
      </tr>`
    })
    .join('')
  return `<article class="card pad-b10">
    <p class="eyebrow">Unassigned valid seats</p>
    <p class="sub muted">Valid seats not yet mapped to a governance group. Assign each seat to scope policies, tiers, and executive reporting.</p>
    <table>
      <thead><tr><th>Computer</th><th>SSO email</th><th>Platform</th><th>Status</th><th>Governance group</th></tr></thead>
      <tbody>${body}</tbody>
    </table>
  </article>`
}

function renderTiersCard(tiers: DashboardPayload['groups']['tiers']): string {
  if (!tiers.length) return ''
  const rows = tiers
    .map(
      (t) => `<tr>
        <td><strong>${esc(t.label)}</strong> <span class="muted">(${esc(t.id)})</span></td>
        <td>${t.entitlements.map((e) => `<span class="pill">${esc(e)}</span>`).join(' ') || '<span class="muted">None</span>'}</td>
      </tr>`
    )
    .join('')
  return `<article class="card pad-b10">
    <p class="eyebrow">Entitlement tiers</p>
    <table>
      <thead><tr><th>Tier</th><th>Included capabilities</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
  </article>`
}

export function renderGroups(data: DashboardPayload, _ctx: RenderCtx): string {
  const { rows, missingGovernance, tiers } = data.groups
  const hasMissingGov = missingGovernance.length > 0
  const seedAction = hasMissingGov
    ? `<button class="primary" type="button" data-groups-seed-governance>Initialize governance groups (${missingGovernance.length})</button>`
    : ''
  const newAction = `<button class="tool" type="button" data-group-create-open>+ New group</button>`

  const gridHtml = rows.length
    ? `<section class="gov-grid" data-governance-grid>${rows.map((g) => renderGroupCard(g, tiers)).join('')}</section>`
    : `<article class="card pad-b10">
        <p class="eyebrow">Mantu Governance Groups</p>
        ${emptyState({
          title: 'Governance groups ready to initialize.',
          description: `Seed the 6 governance groups (${GOVERNANCE_GROUPS.map((g) => g.name).join(', ')}) to organize seats, tiers, and policies.`
        })}
      </article>`

  return `${pageHeader({
    title: 'Groups',
    subtitle: 'Governance groups across Sales, Recruitment, Top Management, IT, Pre-Sales, and Delivery.',
    action: `<div class="row">${seedAction}${newAction}</div>`
  })}
    ${renderKpiStrip(data)}
    ${renderCreateForm(tiers)}
    ${gridHtml}
    ${renderUnassignedSeats(data)}
    ${renderTiersCard(tiers)}`
}
