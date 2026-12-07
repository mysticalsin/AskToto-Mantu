/**
 * Wire contract for a desktop feedback report. The Operator imports this module; it stays free of Node APIs.
 * Unknown keys are rejected. Limits are the plan 4.1 caps.
 */
import { z } from 'zod'

export const FEEDBACK_TEXT_MAX_CHARS = 4000
export const FEEDBACK_LOGS_MAX_BYTES = 262_144
export const FEEDBACK_SCREENSHOT_MAX_BYTES = 900 * 1024
export const FEEDBACK_SCREENSHOT_MAX_EDGE = 1600
export const FEEDBACK_DUMPS_MAX = 5
export const FEEDBACK_BODY_MAX_BYTES = 1_600_000
export const FEEDBACK_FILE_NAME = /^[A-Za-z0-9._-]{1,80}$/
export const FEEDBACK_UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
export const FEEDBACK_KINDS = ['bug', 'feature', 'feedback', 'crash'] as const

const SHA256 = /^[0-9a-f]{64}$/
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length
}

/** Decoded size of a standard base64 string, or null when the alphabet or padding is wrong. */
function base64Bytes(value: string): number | null {
  if (value.length === 0 || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return null
  const pad = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0
  return (value.length * 3) / 4 - pad
}

const dumpSchema = z.strictObject({
  name: z.string().regex(FEEDBACK_FILE_NAME),
  bytes: z.number().int().nonnegative(),
  mtime: z.iso.datetime()
})

const diagnosticsFileSchema = z.strictObject({
  name: z.string().regex(FEEDBACK_FILE_NAME),
  sha256: z.string().regex(SHA256),
  redactions: z.number().int().nonnegative(),
  text: z.string()
})

export const FeedbackReportV1 = z
  .strictObject({
    v: z.literal(1),
    reportId: z.string().regex(FEEDBACK_UUID_V4),
    kind: z.enum(FEEDBACK_KINDS),
    text: z.string().min(1).max(FEEDBACK_TEXT_MAX_CHARS),
    createdAt: z.iso.datetime(),
    app: z.strictObject({
      version: z.string().regex(SEMVER),
      packaged: z.boolean(),
      platform: z.enum(['darwin', 'win32']),
      arch: z.enum(['arm64', 'x64']),
      osVersion: z.string().min(1).max(40)
    }),
    crash: z
      .strictObject({
        prevShutdown: z.enum(['clean', 'unclean', 'unknown']),
        earlyDeath: z.boolean(),
        consecutive: z.number().int().nonnegative(),
        crashLogs: z.number().int().nonnegative(),
        dumps: z.array(dumpSchema).max(FEEDBACK_DUMPS_MAX)
      })
      .nullable(),
    diagnostics: z
      .strictObject({
        files: z.array(diagnosticsFileSchema).min(1)
      })
      .nullable(),
    screenshot: z
      .strictObject({
        mime: z.literal('image/jpeg'),
        width: z.number().int().positive().max(FEEDBACK_SCREENSHOT_MAX_EDGE),
        height: z.number().int().positive().max(FEEDBACK_SCREENSHOT_MAX_EDGE),
        base64: z.string().min(1)
      })
      .nullable()
  })
  .superRefine((report, ctx) => {
    let total = 0
    for (const file of report.diagnostics?.files ?? []) total += utf8Bytes(file.text)
    if (total > FEEDBACK_LOGS_MAX_BYTES) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'diagnostics too large', path: ['diagnostics'] })
    }
    if (report.screenshot) {
      const bytes = base64Bytes(report.screenshot.base64)
      if (bytes === null || bytes > FEEDBACK_SCREENSHOT_MAX_BYTES) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'screenshot too large', path: ['screenshot'] })
      }
    }
    if (utf8Bytes(JSON.stringify(report)) > FEEDBACK_BODY_MAX_BYTES) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'body too large' })
    }
  })

export type FeedbackReport = z.infer<typeof FeedbackReportV1>
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number]
