/** The agent's display name from the workspace list. The raw id is never shown, so an unknown agent gets the fallback. */
export function dustAgentLabel(
  agents: readonly { sId: string; name: string }[] | null | undefined,
  sId: string,
  fallback: string
): string {
  return agents?.find((a) => a.sId === sId)?.name ?? fallback
}
