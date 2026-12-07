/**
 * ExCom Value, Cost & Change Management API route (`GET /v1/admin/impact.json`).
 *
 * Admin-only (Access-gated, `Cache-Control: no-store`). Supports:
 *   - `?days=7|30|90` (default 30)
 *   - `?mode=change|excom` (default `change`; `excom` strips all individual PII server-side)
 *
 * Never reads or returns message/prompt content in either mode.
 */
import { json } from '../http'
import { loadImpactReport, normalizeWindowDays, type ImpactPrivacyMode } from '../impact'
import { type AdminCtx } from './admin-ctx'
import { defineRoute } from './registry'
import { readOperatorSettings } from './settings-store'

function parseMode(raw: string | null): ImpactPrivacyMode {
  return raw === 'excom' ? 'excom' : 'change'
}

export function registerImpactRoutes(): void {
  defineRoute<AdminCtx>({
    method: 'GET',
    pattern: '/v1/admin/impact.json',
    auth: 'admin',
    handler: async (_request, ctx) => {
      const windowDays = normalizeWindowDays(ctx.url.searchParams.get('days'))
      const mode = parseMode(ctx.url.searchParams.get('mode'))
      const { values } = await readOperatorSettings(ctx.env.DB)
      const report = await loadImpactReport(ctx.store, ctx.now, {
        windowDays,
        mode,
        valueSettings: {
          hourlyRate: values.hourlyRate,
          currency: values.currency,
          replacedToolName: values.replacedToolName,
          replacedToolMonthlyPerSeat: values.replacedToolMonthlyPerSeat
        }
      })
      return json({ ok: true, impact: report })
    }
  })
}
