/**
 * Settings page (E12): clean grouped cards exposing all `operator_settings` keys
 * (Reporting Currency, FX Rate, Hourly Rate, Replaced Tool, Rollout Targets, Dormancy Threshold,
 * Owner-only Daily Token Budget, Display Density & Reduced Motion), plus Enrolment & Reference rules.
 */
import type { DashboardPayload } from '../../dashboard'
import { DEFAULT_FX_RATES } from '../../routes/settings-store'
import { esc, pageHeader, type RenderCtx } from '../index'
import { infoTip } from './_shared'
import { renderEnrollmentPanel } from './enrollment-panel'

export function renderSettings(data: DashboardPayload, _ctx: RenderCtx): string {
  const cur = data.impact?.value.currency || data.roi.currency || 'EUR'
  const fx = data.impact?.value.fxRateUsed ?? data.roi.fxRateUsed ?? DEFAULT_FX_RATES.EUR
  const hourly = data.impact?.value.hourlyRate ?? data.roi.hourlyRate
  const replacedName = data.impact?.value.replacedToolName ?? ''
  const replacedMonthly = data.impact?.value.replacedToolMonthlyPerSeat
  const targetAdoption = data.impact?.targets.adoptionPct ?? 60
  const targetHabitual = data.impact?.targets.habitualPct ?? 30
  const dormantDays = data.impact?.targets.dormantThresholdDays ?? 14
  const isOwner = data.role === 'owner' || data.modelPolicy.isOwner || data.enrollment.isOwner

  const currencyOptions = (['EUR', 'USD', 'GBP', 'CHF', 'CAD'] as const)
    .map(
      (code) =>
        `<option value="${code}"${cur === code ? ' selected' : ''}>${code} (default 1 USD = ${DEFAULT_FX_RATES[code]} ${code})</option>`
    )
    .join('')

  const budgetCard = isOwner
    ? `<article class="card set-card" data-settings-budget-card>
        <p class="eyebrow">AI Spend Guardrail (Owner only)${infoTip('Daily Token Budget', 'Optional per-seat daily token cap for managed cloud AI keys. Leave blank for no limit.')}</p>
        <form class="set-form" data-settings-budget-form autocomplete="off">
          <div class="set-grid">
            <label>Daily token budget per seat
              <input name="dailyTokenBudgetPerSeat" type="number" min="0" max="50000000" step="1000" placeholder="Unlimited when empty">
            </label>
          </div>
          <div class="set-actions">
            <button class="primary" type="submit">Save token budget</button>
            <span class="set-status muted" data-settings-status="budget"></span>
          </div>
        </form>
      </article>`
    : `<article class="card set-card" data-settings-budget-card>
        <p class="eyebrow">AI Spend Guardrail (Owner only)</p>
        <p class="sub muted">Daily per-seat token budgets can only be modified by a configured fleet owner.</p>
      </article>`

  return `${pageHeader({ title: 'Settings', subtitle: 'Reporting currency, ROI assumptions, rollout targets, display preferences, and enrolment.' })}
    <div class="set-shell" data-settings-root data-is-owner="${isOwner ? '1' : '0'}">
      <article class="card set-card" data-settings-value-card>
        <p class="eyebrow">Reporting Currency &amp; Value Assumptions${infoTip('Value Assumptions', 'Controls EUR/FX conversion and ROI calculations across Overview, Impact & ExCom, and downloaded Board Packs.')}</p>
        <form class="set-form" data-settings-value-form autocomplete="off">
          <div class="set-grid">
            <label>Reporting currency
              <select name="currency" data-settings-currency>${currencyOptions}</select>
            </label>
            <label>USD-to-currency FX rate
              <input name="usdToCurrencyRate" type="number" min="0.01" max="1000" step="0.01" required value="${esc(String(fx))}" data-settings-fx>
            </label>
            <label>Blended hourly rate (${esc(cur)})
              <input name="hourlyRate" type="number" min="0" max="10000" step="1" placeholder="e.g. 95" value="${hourly != null ? esc(String(hourly)) : ''}">
            </label>
            <label>Replaced tool name
              <input name="replacedToolName" type="text" maxlength="60" placeholder="e.g. Demodesk" value="${esc(replacedName)}">
            </label>
            <label>Replaced tool monthly cost / seat (${esc(cur)})
              <input name="replacedToolMonthlyPerSeat" type="number" min="0" max="5000" step="1" placeholder="e.g. 39" value="${replacedMonthly != null ? esc(String(replacedMonthly)) : ''}">
            </label>
          </div>
          <div class="set-actions">
            <button class="primary" type="submit">Save currency &amp; value</button>
            <span class="set-status muted" data-settings-status="value"></span>
          </div>
        </form>
      </article>

      <article class="card set-card" data-settings-targets-card>
        <p class="eyebrow">Rollout Targets &amp; License Waste${infoTip('Rollout Targets', 'Drives the Executive Brief target progress bars, BU Green/Amber/Red scorecard, and dormant license reclamation threshold.')}</p>
        <form class="set-form" data-settings-targets-form autocomplete="off">
          <div class="set-grid set-grid-3">
            <label>Target Active Adoption (%)
              <input name="targetAdoptionPct" type="number" min="1" max="100" step="1" required value="${targetAdoption}">
            </label>
            <label>Target Habitual Users (%)
              <input name="targetHabitualPct" type="number" min="1" max="100" step="1" required value="${targetHabitual}">
            </label>
            <label>Dormant seat threshold (days)
              <input name="dormantThresholdDays" type="number" min="7" max="90" step="1" required value="${dormantDays}">
            </label>
          </div>
          <div class="set-actions">
            <button class="primary" type="submit">Save rollout targets</button>
            <span class="set-status muted" data-settings-status="targets"></span>
          </div>
        </form>
      </article>

      ${budgetCard}

      <article class="card set-card" data-settings-display-card>
        <p class="eyebrow">Display Density &amp; Motion</p>
        <form class="set-form" data-settings-display-form autocomplete="off">
          <div class="set-grid">
            <label>Table &amp; card density
              <select name="density">
                <option value="comfortable">Comfortable (default)</option>
                <option value="compact">Compact (dense tables)</option>
              </select>
            </label>
            <label>Animation &amp; motion
              <select name="reducedMotion">
                <option value="system">Follow system preference</option>
                <option value="reduce">Reduce motion</option>
              </select>
            </label>
          </div>
          <div class="set-actions">
            <button class="primary" type="submit">Save display preferences</button>
            <span class="set-status muted" data-settings-status="display"></span>
          </div>
        </form>
      </article>

      <article class="card pad-b10">
        <p class="eyebrow">Console Access &amp; Privacy Reference</p>
        <div class="rule"><h3>Access control</h3><p>Sign-in is protected by Cloudflare Access email verification. Administrators, fleet owners, and read-only ExCom viewers are managed through the operator access allowlist.</p></div>
        <div class="rule"><h3>License provisioning</h3><p>Open Licenses, choose a duration, and click Generate license. Paste the one-time code into Métis Settings under Operator license; only the last four characters remain visible after reload.</p></div>
        <div class="rule"><h3>Location &amp; privacy</h3><p>Country, region, and city are derived from network sign-in metadata on heartbeat. Client GPS is never requested and IP addresses are never stored.</p></div>
        <p id="key-msg-settings" class="muted"></p>
      </article>

      ${renderEnrollmentPanel(data)}
    </div>`
}
