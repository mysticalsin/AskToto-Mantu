import { cloudflareConnectHref, operatorAddressCleared } from '@shared/operator'

export type CloudflareConnectResult = { ok: true; href: string } | { ok: false; error: string }

/** Build the Operator OAuth URL. Main opens it with shell.openExternal (https only). */
export function cloudflareConnectTarget(
  settings: { operatorUrl?: string } | null | undefined = {},
  env: Record<string, string | undefined> = process.env
): CloudflareConnectResult {
  if (operatorAddressCleared(settings, env)) {
    return { ok: false, error: 'No Operator is configured, so Cloudflare login is unavailable.' }
  }
  const href = cloudflareConnectHref(settings, env)
  if (!href) return { ok: false, error: 'Operator URL must be https to open Cloudflare login.' }
  return { ok: true, href }
}
