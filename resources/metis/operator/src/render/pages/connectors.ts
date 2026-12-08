/**
 * Connectors page (E12): configured connectors status table backed by `/v1/admin/integrations`,
 * catalog cards backed by `/v1/admin/connectors/catalog`, probe/test & revoke actions, and the
 * Add Connector modal triggered from both page CTA and the rail's `metis:add-connector` event.
 */
import type { DashboardPayload } from '../../dashboard'
import { emptyState, pageHeader, type RenderCtx } from '../index'

export function renderConnectors(_data: DashboardPayload, _ctx: RenderCtx): string {
  return `${pageHeader({
    title: 'Connectors',
    subtitle: 'CRMs, work tools and MCP servers Métis can reach through the Operator.',
    action: `<div class="export-actions">
      <a class="tool" href="/v1/admin/export.csv?table=integrations" download>Export CSV</a>
      <a class="tool" href="/v1/admin/export.xlsx?table=integrations" download>Export XLSX</a>
      <button class="primary" type="button" data-connector-add-open>+ Add connector</button>
    </div>`
  })}
    <div class="conn-shell" data-connectors-root>
      <article class="card pad-b10" data-connectors-card>
        <div class="conn-head">
          <p class="eyebrow mg-0">Configured connectors</p>
          <button type="button" class="tool" data-connectors-refresh>Refresh</button>
        </div>
        <div data-connectors-list>
          ${emptyState({
            title: 'No connectors yet.',
            description: 'Connect a CRM, a work tool or an MCP server and Métis can reach it through the Operator.'
          })}
        </div>
      </article>

      <article class="card pad-b10" data-connectors-catalog-card>
        <p class="eyebrow">Connector catalog</p>
        <p class="sub muted">Select any ready connector to configure credentials and test the connection.</p>
        <div class="conn-catalog-grid" data-connectors-catalog>
          <div class="empty">Loading catalog...</div>
        </div>
      </article>

      <div class="conn-modal-backdrop" data-connector-modal hidden role="dialog" aria-modal="true" aria-labelledby="conn-modal-title">
        <div class="card conn-modal">
          <div class="conn-modal-head">
            <h3 id="conn-modal-title">Add connector</h3>
            <button type="button" class="tool" data-connector-modal-close aria-label="Close modal">Close</button>
          </div>
          <form class="conn-form" data-connector-form autocomplete="off">
            <label>Connector type
              <select name="kind" required data-connector-kind-select></select>
            </label>
            <label>Display label
              <input name="label" type="text" required maxlength="120" placeholder="e.g. Mantu Salesforce Prod">
            </label>
            <div class="conn-dynamic-fields" data-connector-fields></div>
            <div class="conn-form-row">
              <label>Delivery mode
                <select name="mode">
                  <option value="brokered">Brokered via Operator (recommended)</option>
                  <option value="direct">Direct to desktop</option>
                </select>
              </label>
              <label class="conn-check-lbl">
                <input name="allowWrites" type="checkbox"> Allow write actions (create / update records)
              </label>
            </div>
            <label>Notes (optional)
              <input name="notes" type="text" maxlength="500" placeholder="Scope or owner notes">
            </label>
            <p class="conn-probe-msg muted" data-connector-probe-msg></p>
            <div class="conn-modal-actions">
              <button type="button" class="tool" data-connector-test-draft>Test connection</button>
              <button type="submit" class="primary">Save connector</button>
            </div>
          </form>
        </div>
      </div>
    </div>`
}
