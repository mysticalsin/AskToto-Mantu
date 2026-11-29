import { cloudflareConnectHref } from '@shared/operator'

export type CloudflareConnectResult = { ok: true; href: string } | { ok: false; error: string }

/** Build the Operator OAuth URL. Main opens it with shell.openExternal (https only). */
export function cloudflareConnectTarget(
  settings: { operatorUrl?: string } | null | undefined = {},
  env: Record<string, string | undefined> = process.env
): CloudflareConnectResult {
  const href = cloudflareConnectHref(settings, env)
  if (href) return { ok: true, href }
  const fromSettings = settings?.operatorUrl?.trim() ?? ''
  const fromEnv = (env.METIS_OPERATOR_URL ?? '').trim()
  const typed = fromSettings || fromEnv
  if (typed && !/^https:\/\//i.test(typed)) {
    return { ok: false, error: 'Operator URL must be https to open Cloudflare login.' }
  }
  return { ok: false, error: 'No Operator is configured, so Cloudflare login is unavailable.' }
}
