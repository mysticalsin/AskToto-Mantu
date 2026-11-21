export function parseLocalPimStdout(_stdout: string) {
  return {
    ok: false as const,
    status: 'error' as const,
    agenda: [] as Array<Record<string, unknown>>,
    tasks: [] as Array<Record<string, unknown>>,
    agendaAccess: 'unknown' as const,
    taskAccess: 'unknown' as const
  }
}
