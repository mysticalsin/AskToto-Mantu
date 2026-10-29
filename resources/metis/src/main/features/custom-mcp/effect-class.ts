import type { ConnectorEffectClass } from '@shared/connector-effects'
import { classifyBuiltinMcpTool, type McpEffectInput } from '@shared/mcp-effects'
import { isWriteToolName } from '../../mcp/write-tools'
import type { ValidatedTool } from './tool-schema'

/**
 * The effect class of a custom MCP tool (G64 seam, G63). Main derives it from what it validated, never from prose:
 * a tool is `read` only when validation found a read-only hint and a name that does not look like a write or a send.
 * A send-like name is `send`; every other tool, and anything main does not know, is an `irreversible_write`.
 */
export function customToolEffectClass(tool: Pick<ValidatedTool, 'name' | 'effect'>): ConnectorEffectClass {
  const byName = classifyBuiltinMcpTool({ source: 'custom', connectionKind: 'custom', toolName: tool.name })
  if (byName === 'send') return 'send'
  if (tool.effect === 'read' && !isWriteToolName(tool.name)) return 'read'
  return 'irreversible_write'
}

const QUERY_ARGS = ['query', 'q', 'search', 'text']

/** The name of the single query argument, or null when the tool does not have exactly one. */
export function researchQueryArg(tool: Pick<ValidatedTool, 'properties'>): string | null {
  return tool.properties.length === 1 && QUERY_ARGS.includes(tool.properties[0]) ? tool.properties[0] : null
}

/** Server hints may only make a class stricter: a destructive hint takes a read to an irreversible write. */
export function raiseWithHints(base: ConnectorEffectClass, input: McpEffectInput): ConnectorEffectClass {
  if (base === 'read' && (input.annotations?.destructiveHint === true || input.annotations?.readOnlyHint === false)) {
    return 'irreversible_write'
  }
  return base
}
