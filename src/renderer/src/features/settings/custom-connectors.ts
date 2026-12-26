/**
 * Which panel the "Custom connectors" card opens on, and how arrow keys move between its two tabs.
 * Pure helpers so the default and the keyboard model are tested without a DOM.
 */
import type { PublicSettings } from '@shared/ipc'

export type ConnectorTab = 'pipedream' | 'custom'

export const CONNECTOR_TABS: readonly ConnectorTab[] = ['pipedream', 'custom']

/** Pipedream first, unless the owner already saved a custom server and Pipedream is not connected. */
export function defaultConnectorTab(settings: Pick<PublicSettings, 'mcpConnections'>): ConnectorTab {
  const rows = settings.mcpConnections ?? []
  const pipedreamConnected = rows.some((row) => row.id === 'pipedream' && row.connected === true)
  const hasCustom = rows.some((row) => row.kind === 'custom')
  return hasCustom && !pipedreamConnected ? 'custom' : 'pipedream'
}

/** The tab a key press selects (WAI-ARIA tabs: arrows wrap, Home and End jump), or null for any other key. */
export function nextConnectorTab(current: ConnectorTab, key: string): ConnectorTab | null {
  const index = CONNECTOR_TABS.indexOf(current)
  const last = CONNECTOR_TABS.length - 1
  if (key === 'ArrowRight' || key === 'ArrowDown') return CONNECTOR_TABS[index === last ? 0 : index + 1] ?? null
  if (key === 'ArrowLeft' || key === 'ArrowUp') return CONNECTOR_TABS[index === 0 ? last : index - 1] ?? null
  if (key === 'Home') return CONNECTOR_TABS[0] ?? null
  if (key === 'End') return CONNECTOR_TABS[last] ?? null
  return null
}
