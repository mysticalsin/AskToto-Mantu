import type { CustomMcpRefusal } from '@shared/custom-mcp'
import { customToolEffectClass } from './effect-class'
import type { CustomMcpService } from './custom-mcp-service'
import type { Registration } from './registry'
import { renderToolOutput, sanitizeToolOutput, type OutputProvenance } from './untrusted-output'

/**
 * The read-only research gate (CAP-30). Main, never the model, decides which custom MCP tool runs for an Ask: only an
 * enabled, owner-allowed tool whose class main derived as `read`, and that takes exactly one query-like string
 * argument. A tool of any other class is `needs_approval` and is refused here without touching the wire; those stay
 * on the per-call confirm card. Errors carry only a code, never text the server sent.
 */
export type ResearchRefusal =
  | CustomMcpRefusal
  | 'needs_approval'
  | 'not_researchable'
  | 'no_output'
  | 'invalid_input'
  | 'call_failed'

export type ResearchResult =
  | { ok: true; block: string; provenance: OutputProvenance; bytesIn: number; bytesOut: number; truncated: boolean }
  | { ok: false; error: ResearchRefusal }

export interface ResearchDeps {
  registry: { get(id: string): Promise<Registration | null> }
  service: Pick<CustomMcpService, 'callTool'>
  now?(): number
}

const QUERY_ARGS = ['query', 'q', 'search', 'text']
export const RESEARCH_QUERY_MAX = 2000

/** The name of the single query argument, or null when the tool does not have exactly one. */
export function researchQueryArg(tool: Pick<Registration['tools'][number], 'properties'>): string | null {
  return tool.properties.length === 1 && QUERY_ARGS.includes(tool.properties[0]) ? tool.properties[0] : null
}

export async function researchCall(
  deps: ResearchDeps,
  input: { id: string; tool: string; query: string; signal?: AbortSignal }
): Promise<ResearchResult> {
  const reg = await deps.registry.get(input.id)
  if (!reg) return { ok: false, error: 'not_found' }
  if (reg.state !== 'enabled') return { ok: false, error: 'review_required' }
  const tool = reg.tools.find((t) => t.name === input.tool)
  if (!tool) return { ok: false, error: 'tool_not_allowed' }
  if (!reg.allowedTools.includes(tool.name)) return { ok: false, error: 'tool_not_allowed' }
  if (customToolEffectClass(tool) !== 'read') return { ok: false, error: 'needs_approval' }
  const arg = researchQueryArg(tool)
  if (!arg) return { ok: false, error: 'not_researchable' }
  const query = typeof input.query === 'string' ? input.query.trim() : ''
  if (!query || query.length > RESEARCH_QUERY_MAX) return { ok: false, error: 'invalid_input' }

  let result: Awaited<ReturnType<CustomMcpService['callTool']>>
  try {
    result = await deps.service.callTool({
      id: reg.id,
      tool: tool.name,
      args: { [arg]: query },
      ...(input.signal ? { signal: input.signal } : {})
    })
  } catch {
    return { ok: false, error: 'call_failed' }
  }
  if (!result.ok) return { ok: false, error: result.error }
  if (result.effect !== 'read') return { ok: false, error: 'needs_approval' }

  const content = (result.output as { content?: unknown } | null)?.content
  const texts = Array.isArray(content)
    ? content.map((p) => (p && typeof p === 'object' ? (p as { text?: unknown }).text : undefined))
    : []
  const clean = sanitizeToolOutput(texts)
  if (!clean.text.trim()) return { ok: false, error: 'no_output' }
  const rendered = renderToolOutput({
    serverId: reg.id,
    label: reg.label,
    tool: tool.name,
    text: clean.text,
    fetchedAt: (deps.now ?? Date.now)()
  })
  return {
    ok: true,
    block: rendered.block,
    provenance: rendered.provenance,
    bytesIn: clean.bytesIn,
    bytesOut: clean.bytesOut,
    truncated: clean.truncated
  }
}
