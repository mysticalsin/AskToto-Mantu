import { isReadOnlyMcpKind } from './brain-connectors'
import type { ConnectorEffectClass } from './connector-effects'

/** Where an MCP tool call comes from. `custom` is the G63 seam: nothing classifies it until G63 registers a classifier. */
export type McpToolSource = 'builtin' | 'operator' | 'custom'

export interface McpEffectInput {
  source: McpToolSource
  /** The connection kind, or an Operator connection id. */
  connectionKind: string
  toolName: string
  /** Server-declared hints. Untrusted: they can only make a class stricter. */
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean }
}

/** `null` means "this source cannot classify the call"; the caller refuses it. */
export type McpEffectClassifier = (input: McpEffectInput) => ConnectorEffectClass | null

const READ_NAME = /^(?:search|query|q|text)$|(?:^|_)search(?:_|$)/i
const SEND_LIKE = /send|mail|invite|share/i
const REVERSIBLE_TASK = /^(?:[\w-]+[_-])?create[_-]?task$/i

/**
 * Read-only Brain connections may search. A send-like name is `send`. Creating a task on a
 * writable connection is reversible. Every other tool starts at `irreversible_write`.
 */
export function classifyBuiltinMcpTool(input: McpEffectInput): ConnectorEffectClass {
  const { connectionKind, toolName } = input
  if (SEND_LIKE.test(toolName)) return 'send'
  if (isReadOnlyMcpKind(connectionKind) && READ_NAME.test(toolName) && !input.annotations?.destructiveHint) {
    return 'read'
  }
  if (!isReadOnlyMcpKind(connectionKind) && REVERSIBLE_TASK.test(toolName)) return 'reversible_write'
  return 'irreversible_write'
}
