/**
 * Brain privacy page (enterprise plan S4): what the second brain may keep for this organisation, and the aggregated,
 * content-free count of what the retention filter removed. Both load themselves from the admin JSON routes
 * (`/v1/admin/brain-policy.json`, `/v1/admin/brain-privacy.json`) in a page-local inline `<script nonce>`, like the
 * Models page: a full reload on save keeps the page independent of the SPA bundle's page maps, and the Worker
 * route (owner-only PUT) is the enforcement boundary; this only hides a form the request would be refused anyway.
 *
 * Not on this page, deliberately: any control for special-category data, personal-life content, contact details or
 * confidential meetings. Those are always dropped / excluded and cannot be loosened (src/shared/brain-policy.ts).
 */
import type { DashboardPayload } from '../../dashboard'
import { esc, pageHeader, type RenderCtx } from '../index'
import { BRAIN_MAX_RETENTION_MONTHS, RECRUITING_DEFAULT_RETENTION_MONTHS } from '../../../../src/shared/brain-policy'
import { BRAIN_FILTER_COUNT_KEYS, BRAIN_SKIP_REASONS } from '../../../../src/shared/brain-filter-event'

export const BRAIN_COUNT_LABELS: Record<(typeof BRAIN_FILTER_COUNT_KEYS)[number], string> = {
  special: 'Special-category items removed',
  personal: 'Personal-life items removed',
  protected: 'Protected hiring characteristics removed',
  contact: 'Contact details stripped',
  evidence: 'Items dropped for missing evidence',
  outofscope: 'Items outside internal-call scope',
  kept: 'Items kept',
  dropped: 'Items dropped (all reasons)'
}

export const BRAIN_SKIP_LABELS: Record<(typeof BRAIN_SKIP_REASONS)[number], string> = {
  confidential: 'Confidential meetings',
  employment_excluded: 'Interviews (recruiting switched off)',
  personal: 'Personal calls',
  unclassified: 'Waiting for a call type',
  brain_disabled: 'Brain switched off',
  retention_expired: 'Past the retention limit'
}

function script(nonce: string): string {
  return `<script nonce="${esc(nonce)}">(function () {
  var COUNT_LABELS = ${JSON.stringify(BRAIN_COUNT_LABELS)};
  var SKIP_LABELS = ${JSON.stringify(BRAIN_SKIP_LABELS)};
  var form = document.getElementById('brain-policy-form');
  var msg = document.getElementById('brain-policy-msg');
  var note = document.getElementById('brain-policy-note');
  function el(id) { return document.getElementById(id); }
  function text(s) { var d = document.createElement('span'); d.textContent = String(s); return d.innerHTML; }
  function fill(policy, isOwner) {
    if (!form) return;
    var p = policy || { enabled: true, employment: 'recruiting', recruitingRetentionMonths: ${RECRUITING_DEFAULT_RETENTION_MONTHS}, brainRetentionMonths: ${BRAIN_MAX_RETENTION_MONTHS}, opportunityPass: true, coaching: true };
    form.enabled.checked = !!p.enabled;
    form.recruiting.checked = p.employment === 'recruiting';
    form.recruitingRetentionMonths.value = p.recruitingRetentionMonths;
    form.brainRetentionMonths.value = p.brainRetentionMonths;
    form.opportunityPass.checked = !!p.opportunityPass;
    form.coaching.checked = !!p.coaching;
    if (note) note.textContent = policy ? 'Policy v' + policy.version + ' saved by ' + policy.updatedBy + '.' : 'Not managed: every app uses the defaults shown here.';
    var inputs = form.querySelectorAll('input,button');
    for (var i = 0; i < inputs.length; i++) inputs[i].disabled = !isOwner;
    if (!isOwner && msg) msg.textContent = 'Only the owner can change this policy.';
  }
  function load() {
    fetch('/v1/admin/brain-policy.json').then(function (r) { return r.json(); }).then(function (b) { fill(b.policy, b.isOwner); });
    fetch('/v1/admin/brain-privacy.json').then(function (r) { return r.json(); }).then(function (b) {
      var r = b && b.report; var out = el('brain-report'); if (!r || !out) return;
      var rows = '';
      Object.keys(COUNT_LABELS).forEach(function (k) { rows += '<tr><td>' + text(COUNT_LABELS[k]) + '</td><td>' + text(r.categories[k] || 0) + '</td></tr>'; });
      var skips = '';
      Object.keys(SKIP_LABELS).forEach(function (k) { skips += '<tr><td>' + text(SKIP_LABELS[k]) + '</td><td>' + text(r.skippedByReason[k] || 0) + '</td></tr>'; });
      out.innerHTML = '<p class="muted">Last ' + text(r.windowDays) + ' days. ' + text(r.filtered) + ' meetings filtered, ' + text(r.skipped) + ' skipped. Counts only; no content is ever sent here.</p>'
        + '<table><thead><tr><th>Removed by the filter</th><th>Items</th></tr></thead><tbody>' + rows + '</tbody></table>'
        + '<table><thead><tr><th>Skipped meetings</th><th>Meetings</th></tr></thead><tbody>' + skips + '</tbody></table>';
    });
  }
  if (form) form.addEventListener('submit', function (e) {
    e.preventDefault();
    var body = {
      enabled: form.enabled.checked,
      employment: form.recruiting.checked ? 'recruiting' : 'exclude',
      recruitingRetentionMonths: Number(form.recruitingRetentionMonths.value),
      brainRetentionMonths: Number(form.brainRetentionMonths.value),
      opportunityPass: form.opportunityPass.checked,
      coaching: form.coaching.checked,
      confidential: 'exclude'
    };
    if (msg) msg.textContent = 'Saving…';
    fetch('/v1/admin/brain-policy.json', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (res) { return res.json().then(function (j) { return { ok: res.ok, body: j }; }); })
      .then(function (r) {
        if (!r.ok || !r.body || r.body.ok === false) { if (msg) msg.textContent = (r.body && r.body.error) || 'Could not save the brain policy.'; return; }
        if (msg) msg.textContent = 'Saved. Devices pick it up within a minute.';
        fill(r.body.policy, true);
      }).catch(function () { if (msg) msg.textContent = 'Could not reach the Operator.'; });
  });
  load();
})();</script>`
}

export function renderBrain(_data: DashboardPayload, ctx: RenderCtx): string {
  const form = `<article class="card pad-b10">
    <p class="eyebrow">What the brain may keep</p>
    <p id="brain-policy-note" class="muted">Loading…</p>
    <form id="brain-policy-form">
      <div class="rule"><label><input type="checkbox" name="enabled"> Brain on. Off pauses new meetings entering the brain; nothing already stored is deleted.</label></div>
      <div class="rule"><label><input type="checkbox" name="recruiting"> Keep interviews as a separate recruiting context. Off stops recruiting ingest and retracts what is stored.</label></div>
      <div class="rule"><label>Recruiting data kept for (months, 1 to ${RECRUITING_DEFAULT_RETENTION_MONTHS}) <input type="number" name="recruitingRetentionMonths" min="1" max="${RECRUITING_DEFAULT_RETENTION_MONTHS}" step="1"></label></div>
      <div class="rule"><label>Brain-derived data kept for (months, 1 to ${BRAIN_MAX_RETENTION_MONTHS}) <input type="number" name="brainRetentionMonths" min="1" max="${BRAIN_MAX_RETENTION_MONTHS}" step="1"></label></div>
      <div class="rule"><label><input type="checkbox" name="opportunityPass"> Opportunity analysis (objections, competitors, buying signals, next steps)</label></div>
      <div class="rule"><label><input type="checkbox" name="coaching"> Coaching (what you could have done differently, call metrics)</label></div>
      <p class="muted">Always on, not configurable: special-category data (health, ethnicity, religion, politics, union, sex life, genetic, biometric, criminal) is dropped before storage; personal-life content is dropped; contact details are stripped; confidential meetings are never ingested. Retention can only be shortened.</p>
      <button type="submit" class="primary">Save policy</button>
      <p id="brain-policy-msg" class="muted"></p>
    </form>
  </article>`
  const report = `<article class="card pad-b10">
    <p class="eyebrow">Retention filter report</p>
    <div id="brain-report"><p class="muted">Loading…</p></div>
  </article>`
  return `${pageHeader({ title: 'Brain privacy', subtitle: 'What the second brain keeps, for how long, and what it filtered out.' })}
    ${form}
    ${report}
    ${ctx.nonce ? script(ctx.nonce) : ''}`
}
