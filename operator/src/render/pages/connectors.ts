/**
 * Connectors page. One catalog tile per publicConnectorCatalog() entry. needs-oauth tiles stay
 * inert. Ready tiles are not marked connected and this page does not claim a connection succeeded.
 */
import type { DashboardPayload } from '../../dashboard'
import { publicConnectorCatalog } from '../../connectors/catalog'
import { pageHeader, type RenderCtx } from '../index'
import { catalogTile } from '../primitives'

export function renderConnectors(_data: DashboardPayload, _ctx: RenderCtx): string {
  const tiles = publicConnectorCatalog()
    .map((entry) =>
      catalogTile({
        kind: entry.kind,
        label: entry.label,
        transport: entry.transport,
        state: entry.availability === 'needs-oauth' ? 'needs-oauth' : 'ready'
      })
    )
    .join('')
  return `${pageHeader({ title: 'Connectors', subtitle: 'CRMs, work tools and MCP servers Métis can reach through the Operator.' })}
    <div class="catalog-grid">${tiles}</div>`
}
