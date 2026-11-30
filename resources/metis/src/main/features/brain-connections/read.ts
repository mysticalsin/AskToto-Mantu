/**
 * One read from a saved Brain connection, through the caller's MCP transport.
 * The coach uses this for customers, deals and past meetings. Writes are not offered.
 */
import { pickReadTool } from '@shared/brain-connectors'

export async function readBrainConnection(
  tools: readonly string[],
  query: string,
  call: (tool: string, args: Record<string, string>) => Promise<{ ok: boolean; text?: string }>
): Promise<string[]> {
  const tool = pickReadTool(tools)
  if (!tool || !query.trim()) return []
  try {
    const result = await call(tool, { query })
    if (!result.ok || typeof result.text !== 'string' || !result.text.trim()) return []
    return [result.text]
  } catch {
    return []
  }
}
