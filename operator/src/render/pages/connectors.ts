/**
 * Connectors page. One catalog tile per publicConnectorCatalog() entry, plus a hidden test
 * drawer. needs-oauth tiles stay inert. Ready tiles are not marked connected. The drawer can
 * test a credential; it does not save a connection.
 */
import type { DashboardPayload } from '../../dashboard'
import { publicConnectorCatalog } from '../../connectors/catalog'
import { connectionDrawer } from '../detail-drawer'
import { pageHeader, type RenderCtx } from '../index'
import { catalogTile } from '../primitives'

export function renderConnectors(_data: DashboardPayload, _ctx: RenderCtx): string {
  const catalog = publicConnectorCatalog()
  const tiles = catalog
    .map((entry) =>
      catalogTile({
        kind: entry.kind,
        label: entry.label,
        transport: entry.transport,
        state: entry.availability === 'needs-oauth' ? 'needs-oauth' : 'ready'
      })
    )
    .join('')
  const catalogJson = JSON.stringify(
    catalog.map((entry) => ({
      kind: entry.kind,
      label: entry.label,
      docsUrl: entry.docsUrl,
      auth: entry.auth,
      availability: entry.availability,
      fields: entry.fields
    }))
  ).replace(/</g, '\\u003c')
  const drawer = connectionDrawer(
    { kind: 'connector', label: 'Connector' },
    {
      footer:
        '<label class="lbl" for="connection-drawer-label">Label</label><input id="connection-drawer-label" type="text" autocomplete="off"><button type="button" class="btn" id="connection-drawer-test">Test</button><button type="button" class="btn" id="connection-drawer-save" disabled>Save</button>'
    }
  )
  return `${pageHeader({ title: 'Connectors', subtitle: 'CRMs, work tools and MCP servers Métis can reach through the Operator.' })}
    <div class="catalog-grid">${tiles}</div>
    ${drawer}
    <script type="application/json" id="connector-catalog">${catalogJson}</script>`
}
