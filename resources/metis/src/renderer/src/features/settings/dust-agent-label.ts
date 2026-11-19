/** The agent's display name from the workspace list. */
export function dustAgentLabel(
  agents: readonly { sId: string; name: string }[] | null | undefined,
  sId: string,
  _fallback: string
): string {
  return agents?.find((a) => a.sId === sId)?.name ?? sId
}
