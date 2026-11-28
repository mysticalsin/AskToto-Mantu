export async function joinerMark(oid: string, deviceId: string): Promise<string> {
  const material = `${oid.toLowerCase()}\n${deviceId.toLowerCase()}`
  return digestHex(material)
}

export async function meetingKey(threadId: string): Promise<{ full: string; mk: string }> {
  const full = await digestHex(threadId)
  return { full, mk: full.slice(0, 12) }
}

async function digestHex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  let hex = ''
  for (const byte of new Uint8Array(digest)) hex += byte.toString(16).padStart(2, '0')
  return hex
}

/**
 * Workers Logs indexes one object argument as structured fields (evt, state, code, mk only).
 * VERIFIED: https://developers.cloudflare.com/workers/observability/logs/workers-logs/
 * observability.enabled is set in wrangler.jsonc. The info channel carries that object.
 */
export function audit(evt: string, state: string, code: number, mk: string): void {
  console.info({ evt, state, code, mk })
}
