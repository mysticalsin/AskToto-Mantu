/** A rejected brain invoke folded into the { ok: false, error } shape every correction handler on the
 *  record page already branches on, so a throw on the main side (a locked wiki file, a sender check)
 *  reaches the row as its error text instead of leaving its busy flag set until the page remounts. */
export function ipcFailure(e: unknown): { ok: false; error: string } {
  return { ok: false, error: e instanceof Error ? e.message : String(e) }
}
