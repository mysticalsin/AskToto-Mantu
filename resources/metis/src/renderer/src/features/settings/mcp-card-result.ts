const MCP_TEST_FAILED = 'Could not connect. Try again.'

/** A thrown IPC answer is dropped. Its text can carry an endpoint or a key. */
export async function readMcp<T>(call: () => Promise<T>): Promise<T | undefined> {
  try {
    return await call()
  } catch {
    return undefined
  }
}

export function hasOkFlag(value: unknown): value is {
  ok: boolean
  error?: string
  tools?: string[]
  clickupListId?: string
  clickupListName?: string
} {
  return typeof value === 'object' && value !== null && typeof (value as { ok?: unknown }).ok === 'boolean'
}

export function toolNames(tools: unknown): string[] {
  if (!Array.isArray(tools)) return []
  return tools.filter((tool): tool is string => typeof tool === 'string')
}

/** A refusal is shown only when it is already a sentence. Objects and blanks are not. */
export function errorText(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? value : fallback
}

export function applyTestResult(
  raw: unknown,
  set: (next: { phase: 'tested' | 'error'; error: string | null; tools: string[] | null }) => void
): void {
  if (!hasOkFlag(raw)) {
    set({ phase: 'error', error: MCP_TEST_FAILED, tools: null })
    return
  }
  if (raw.ok) set({ phase: 'tested', error: null, tools: toolNames(raw.tools) })
  else set({ phase: 'error', error: errorText(raw.error, 'Could not connect.'), tools: null })
}

/**
 * One settings write at a time. The second click returns without starting another call, and the attempt
 * token drops a test result that belongs to the values from before this write.
 */
export function runExclusive(
  held: { current: boolean },
  attempt: { current: number },
  body: () => Promise<void>
): Promise<void> {
  if (held.current) return Promise.resolve()
  held.current = true
  attempt.current += 1
  return body().finally(() => {
    held.current = false
  })
}
