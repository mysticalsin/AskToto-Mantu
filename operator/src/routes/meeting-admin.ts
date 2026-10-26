/**
 * CAP-41 admin routes (console). They live under `/v1/admin/*`, so Access identity, CSRF and the admin mutation rate
 * limit come from `index.ts`. Reads are any-admin; every mutation is owner-only (`not-owner`, like model policy).
 * Mutations are audited with a before/after snapshot of NUMBERS AND SWITCHES only. The meeting audit read returns the
 * content-free `meeting_audit` rows (no transcript, no names, no URLs by schema).
 *
 *   GET  /v1/admin/meeting-bot/settings.json   switches, quotas, effective kill switch, bot minutes used this month
 *   PUT  /v1/admin/meeting-bot/settings.json   owner: partial update (enabled, killSwitch, orgId, region, caps, retention)
 *   POST /v1/admin/meeting-bot/kill-switch     owner: {on} global emergency stop (active bots leave on next heartbeat)
 *   GET  /v1/admin/meeting-bot/audit.json      ?meetingKey=&limit=  newest first
 */
import { z } from 'zod'
import { isMeetingKey } from '../../../src/shared/meeting-participant/meeting-key'
import { isAdminEmail, isOwnerEmail } from '../access'
import { json } from '../http'
import { botMinutesUsedThisMonth } from '../meeting-claims-seat'
import { envKillSwitch, readMeetingBotSettings, writeMeetingBotSettings } from '../meeting-policy'
import { auditLog, safeAuditText, type AdminCtx } from './admin-ctx'
import { defineRoute } from './registry'

const SettingsPatch = z.strictObject({
  enabled: z.boolean().optional(),
  killSwitch: z.boolean().optional(),
  orgId: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/).optional(),
  region: z.enum(['eu', 'us']).optional(),
  maxConcurrentBots: z.number().int().min(1).max(1000).nullable().optional(),
  monthlyBotMinutes: z.number().int().min(0).max(10_000_000).nullable().optional(),
  retentionDays: z.number().int().min(1).max(365).optional()
})
const KillSwitch = z.strictObject({ on: z.boolean() })

async function ownerGate(ctx: AdminCtx, action: string): Promise<Response | null> {
  if (!isAdminEmail(ctx.email, ctx.env)) return json({ ok: false, error: 'Access required' }, 401)
  if (isOwnerEmail(ctx.email, ctx.env)) return null
  await auditLog(ctx, 'meeting-bot.denied', null, safeAuditText(`${action} requires an owner`))
  return json({ ok: false, error: 'Only the owner may change the meeting bot settings.', code: 'not-owner' }, 403)
}

async function readJson(request: Request): Promise<unknown> {
  return request.json().catch(() => null)
}

function summary(s: object): string {
  return safeAuditText(JSON.stringify(s), 400)
}

export function registerMeetingAdminRoutes(): void {
  defineRoute<AdminCtx>({
    method: 'GET',
    pattern: '/v1/admin/meeting-bot/settings.json',
    auth: 'admin',
    handler: async (_request, ctx) => {
      const settings = await readMeetingBotSettings(ctx.store)
      const used = ctx.env.DB ? await botMinutesUsedThisMonth(ctx.env.DB, ctx.now).catch(() => null) : null
      return json({
        ok: true,
        settings,
        effectiveKillSwitch: settings.killSwitch || envKillSwitch(ctx.env),
        botMinutesUsed: used,
        isOwner: isOwnerEmail(ctx.email, ctx.env)
      })
    }
  })
  defineRoute<AdminCtx>({
    method: 'PUT',
    pattern: '/v1/admin/meeting-bot/settings.json',
    auth: 'admin',
    handler: async (request, ctx) => {
      const refused = await ownerGate(ctx, 'settings')
      if (refused) return refused
      const parsed = SettingsPatch.safeParse(await readJson(request))
      if (!parsed.success) return json({ ok: false, error: 'invalid request' }, 400)
      const { before, after } = await writeMeetingBotSettings(ctx.store, parsed.data, ctx.email, ctx.now)
      await auditLog(ctx, 'meeting-bot.settings', null, summary({ before, after }))
      return json({ ok: true, settings: after })
    }
  })
  defineRoute<AdminCtx>({
    method: 'POST',
    pattern: '/v1/admin/meeting-bot/kill-switch',
    auth: 'admin',
    handler: async (request, ctx) => {
      const refused = await ownerGate(ctx, 'kill-switch')
      if (refused) return refused
      const parsed = KillSwitch.safeParse(await readJson(request))
      if (!parsed.success) return json({ ok: false, error: 'invalid request' }, 400)
      const { after } = await writeMeetingBotSettings(ctx.store, { killSwitch: parsed.data.on }, ctx.email, ctx.now)
      await auditLog(ctx, 'meeting-bot.kill-switch', null, `on ${parsed.data.on}`)
      return json({ ok: true, killSwitch: after.killSwitch })
    }
  })
  defineRoute<AdminCtx>({
    method: 'GET',
    pattern: '/v1/admin/meeting-bot/audit.json',
    auth: 'admin',
    handler: async (_request, ctx) => {
      const key = ctx.url.searchParams.get('meetingKey')
      if (key !== null && !isMeetingKey(key)) return json({ ok: false, error: 'invalid meetingKey' }, 400)
      const rawLimit = ctx.url.searchParams.get('limit')
      const limit = rawLimit === null ? 50 : Number(rawLimit)
      if (!Number.isInteger(limit) || limit < 1 || limit > 200) return json({ ok: false, error: 'invalid limit' }, 400)
      if (!ctx.env.DB) return json({ ok: false, error: 'db unbound' }, 503)
      try {
        // A public meeting key covers the sessions of every organisation that had one (`<key>@<org>`).
        const where = key ? `WHERE (meeting_key = ? OR meeting_key LIKE ? || '@%')` : ''
        const stmt = ctx.env.DB.prepare(
          `SELECT id, meeting_key, at, actor, event, detail FROM meeting_audit ${where} ORDER BY id DESC LIMIT ?`
        )
        const res = await (key ? stmt.bind(key, key, limit) : stmt.bind(limit)).all()
        return json({ ok: true, rows: res.results ?? [] })
      } catch {
        return json({ ok: false, error: 'not migrated' }, 503)
      }
    }
  })
}
