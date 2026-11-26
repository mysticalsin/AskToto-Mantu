import path from 'node:path'

/**
 * Canonical form of a server URL for allowlist comparison: lowercase scheme and host, default port dropped, no query,
 * no fragment, no trailing slash. Returns null for anything unparsable or carrying credentials (never matchable).
 */
export function canonicalUrl(raw: string): string | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.username || url.password) return null
  // The URL parser lowercases scheme and host and drops the default port for the scheme.
  const pathname = url.pathname.replace(/\/+$/, '')
  return `${url.protocol}//${url.host}${pathname}`
}

/**
 * Canonical form of a command path for pin comparison. On win32 it is separator- and case-insensitive; elsewhere it is
 * normalised but case-sensitive. The platform is injected so Windows behaviour is testable on any host.
 */
export function canonicalCommand(rawPath: string, platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? path.win32.normalize(rawPath).toLowerCase() : path.posix.normalize(rawPath)
}
