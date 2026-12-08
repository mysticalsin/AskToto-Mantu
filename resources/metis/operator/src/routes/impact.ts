/**
 * ExCom Value, Cost & Change Management API routes:
 *   - `GET /v1/admin/impact.json` (admin, owner, or read-only viewer; viewer is server-locked to `mode = 'excom'`)
 *   - `POST /v1/admin/impact/reclaim-dormant` (admin/owner only; strictly 403 for viewer; supports `dryRun: true`)
 *
 * Never reads or returns message/prompt content in any mode.
 */
import { json } from '../http'
import {
  findDormantLicensedSeats,
  loadImpactReport,
  normalizeWindowDays,
  type ImpactPrivacyMode
} from '../impact'
import { auditLog, safeAuditText, type AdminCtx } from './admin-ctx'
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
    viewerAllowed: true,
    handler: async (_request, ctx) => {
      const windowDays = normalizeWindowDays(ctx.url.searchParams.get('days'))
      // E7: viewers are strictly locked to zero-PII excom mode server-side.
      const mode: ImpactPrivacyMode = ctx.role === 'viewer' ? 'excom' : parseMode(ctx.url.searchParams.get('mode'))
      const { values } = await readOperatorSettings(ctx.env.DB)
      const report = await loadImpactReport(ctx.store, ctx.now, {
        windowDays,
        mode,
        valueSettings: {
          hourlyRate: values.hourlyRate,
          currency: values.currency,
          usdToCurrencyRate: values.usdToCurrencyRate,
          replacedToolName: values.replacedToolName,
          replacedToolMonthlyPerSeat: values.replacedToolMonthlyPerSeat,
          targetAdoptionPct: values.targetAdoptionPct,
          targetHabitualPct: values.targetHabitualPct,
          dormantThresholdDays: values.dormantThresholdDays
        }
      })
      return json({ ok: true, role: ctx.role, impact: report })
    }
  })

  defineRoute<AdminCtx>({
    method: 'POST',
    pattern: '/v1/admin/impact/reclaim-dormant',
    auth: 'admin',
    viewerAllowed: false,
    handler: async (request, ctx) => {
      const body = (await request.json().catch(() => ({}))) as {
        dryRun?: unknown
        thresholdDays?: unknown
        groupName?: unknown
        deviceIds?: unknown
      }
      const { values } = await readOperatorSettings(ctx.env.DB)
      const rawThreshold =
        typeof body.thresholdDays === 'number' && Number.isFinite(body.thresholdDays)
          ? Math.round(body.thresholdDays)
          : values.dormantThresholdDays
      if (rawThreshold < 7 || rawThreshold > 90) {
        return json({ ok: false, error: 'thresholdDays must be between 7 and 90' }, 400)
      }
      const dryRun = body.dryRun === true
      const groupName = typeof body.groupName === 'string' && body.groupName.trim() ? body.groupName.trim() : undefined
      const deviceIds = Array.isArray(body.deviceIds)
        ? body.deviceIds.filter((d): d is string => typeof d === 'string' && d.trim().length > 0)
        : undefined

      const candidates = await findDormantLicensedSeats(ctx.store, ctx.now, {
        thresholdDays: rawThreshold,
        groupName,
        deviceIds
      })

      if (dryRun) {
        return json({
          ok: true,
          dryRun: true,
          thresholdDays: rawThreshold,
          count: candidates.length,
          seats: candidates
        })
      }

      let reclaimedCount = 0
      const reclaimedDeviceIds: string[] = []
      for (const c of candidates) {
        if (c.licenseJti) {
          await ctx.store.revokeIssuedLicense(c.licenseJti, ctx.now)
        }
        const ok = await ctx.store.updateSeatApproval(c.deviceId, 'revoked')
        if (ok || c.licenseJti) {
          reclaimedCount++
          reclaimedDeviceIds.push(c.deviceId)
        }
      }

      const detail = safeAuditText(
        `reclaimed=${reclaimedCount} thresholdDays=${rawThreshold}${groupName ? ` group=${groupName}` : ''}`,
        240
      )
      await auditLog(ctx, 'impact-reclaim-dormant', null, detail)

      return json({
        ok: true,
        dryRun: false,
        thresholdDays: rawThreshold,
        reclaimedCount,
        reclaimedDeviceIds,
        seats: candidates
      })
    }
  })
}
