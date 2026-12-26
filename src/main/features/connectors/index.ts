export { bootstrapConnectorAccounts } from './connector-accounts-bootstrap'
export type { ConnectorAccountsBootstrapDeps } from './connector-accounts-bootstrap'
export {
  accountChoiceBroker,
  configureAccountChoiceDelivery,
  configureConnectorAccountRuntime,
  connectorCatalog,
  connectorConfirmBroker,
  connectorExecutor,
  connectorReadReady,
  ensureCurrentConnectorAccount,
  runConnectorWrite,
  runConnectorWriteDetailed
} from './connector-runtime'
export type { ConnectorAccountRuntime } from './connector-runtime'
// Primitives other features (custom MCP, G63) compose: scoped refs, the atomic scoped store, the catalog and executor.
export { connectorAccountScopeKey, deriveConnectorAccountRef } from './account-ref'
export type { ConnectorAccountScope, ExecutorAccountResolver } from './account-ref'
export { within, writeJsonAtomic } from './account-store'
export { createCatalogPublisher } from './catalog-publisher'
export { createActionGuardWriteGate, createConnectorExecutor, writeArgsHash } from './connector-executor'
export type { ConnectorGrantSeam, ConnectorHandlers } from './connector-executor'
export { createConnectorConfirmBroker } from './connector-confirm-broker'
export type { ConfirmOutcome, ConnectorConfirmRequest } from './connector-confirm-broker'
export { mcpCallRuntime, mcpTargetFor, registerMcpEffectClassifier } from './mcp-call-runtime'
export { createMcpPushTransport } from './mcp-refresh-transport'
export { odooAuthenticate } from './odoo-jsonrpc-authenticate'
export type {
  OdooAuthenticateDeps,
  OdooAuthenticateInput,
  OdooAuthenticateResult
} from './odoo-jsonrpc-authenticate'
export { createOdooPinnedFetch } from './odoo-pinned-fetch'
export { readOdooCoach } from './odoo-jsonrpc-search'
export type { OdooCoachDeps, OdooCoachResult } from './odoo-jsonrpc-search'
export { ODOO_JSONRPC_WRITE_TOOLS, writeOdooMeeting } from './odoo-jsonrpc-write'
export type { OdooJsonRpcWriteTool, OdooWriteDeps } from './odoo-jsonrpc-write'
