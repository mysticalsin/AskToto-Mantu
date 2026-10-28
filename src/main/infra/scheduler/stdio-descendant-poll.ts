/** The poll that lets the process registry see a custom-MCP stdio server's descendants while it runs. */
export function startStdioDescendantPoll(poll: () => void, everyMs: number): () => void {
  poll()
  const timer = setInterval(poll, everyMs)
  timer.unref?.()
  return () => clearInterval(timer)
}
