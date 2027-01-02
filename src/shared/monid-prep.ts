import { z } from 'zod'

/**
 * Monid.ai 360 Pre-Meeting Prep and Second Brain Enrichment contracts.
 * Shared across main, preload, and renderer. Zero Electron or Node imports.
 */

export const MONID_API_HOST = 'api.monid.ai'
export const MONID_API_BASE = `https://${MONID_API_HOST}`

export const MONID_PREP_IPC = {
  status: 'monid-prep:status',
  saveKey: 'monid-prep:save-key',
  clearKey: 'monid-prep:clear-key',
  enrichPerson: 'monid-prep:enrich-person',
  enrichMeeting: 'monid-prep:enrich-meeting',
  syncSecondBrain: 'monid-prep:sync-second-brain'
} as const

export const MONID_MAX_ATTENDEES_PER_MEETING = 3
export const MONID_CACHE_TTL_MS = 24 * 60 * 60_000
export const MONID_REQUEST_TIMEOUT_MS = 25_000
export const MONID_PREBRIEF_TIMEOUT_MS = 18_000

export const MonidSaveKeyPayloadSchema = z
  .object({
    apiKey: z.string().trim().min(8).max(256)
  })
  .strict()
export type MonidSaveKeyPayload = z.infer<typeof MonidSaveKeyPayloadSchema>

export const MonidAttendeeQuerySchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    email: z.string().trim().max(200).optional(),
    company: z.string().trim().max(120).optional(),
    domain: z.string().trim().max(120).optional(),
    linkedinUrl: z.string().trim().max(300).optional()
  })
  .strict()
export type MonidAttendeeQuery = z.infer<typeof MonidAttendeeQuerySchema>

export const MonidMeetingPrepRequestSchema = z
  .object({
    subject: z.string().trim().min(1).max(240),
    startIso: z.string().trim().max(64).optional(),
    company: z.string().trim().max(120).optional(),
    domain: z.string().trim().max(120).optional(),
    attendees: z.array(MonidAttendeeQuerySchema).max(12).default([]),
    includePosts: z.boolean().default(false)
  })
  .strict()
export type MonidMeetingPrepRequest = z.infer<typeof MonidMeetingPrepRequestSchema>

export const MonidPastRoleSchema = z
  .object({
    title: z.string().max(120),
    company: z.string().max(120),
    period: z.string().max(60).optional()
  })
  .strict()
export type MonidPastRole = z.infer<typeof MonidPastRoleSchema>

export const MonidPersonSnapshotSchema = z
  .object({
    name: z.string().min(1).max(120),
    headline: z.string().max(240).nullable(),
    title: z.string().max(140).nullable(),
    company: z.string().max(120).nullable(),
    seniority: z.string().max(80).nullable(),
    department: z.string().max(80).nullable(),
    location: z.string().max(140).nullable(),
    summary: z.string().max(500).nullable(),
    linkedinUrl: z.string().max(300).nullable(),
    followerCount: z.number().int().nonnegative().nullable(),
    tenureStart: z.string().max(40).nullable(),
    pastRoles: z.array(MonidPastRoleSchema).max(4).default([]),
    education: z.array(z.string().max(140)).max(2).default([]),
    recentPosts: z.array(z.string().max(240)).max(3).default([]),
    sources: z.array(z.string().max(80)).max(6).default([]),
    cached: z.boolean().default(false)
  })
  .strict()
export type MonidPersonSnapshot = z.infer<typeof MonidPersonSnapshotSchema>

export const MonidCompanyPostSchema = z
  .object({
    text: z.string().min(1).max(240),
    url: z.string().max(400).nullable(),
    publishedAt: z.string().max(40).nullable(),
    reactions: z.number().int().nonnegative().nullable()
  })
  .strict()
export type MonidCompanyPost = z.infer<typeof MonidCompanyPostSchema>

export const MonidCompanySnapshotSchema = z
  .object({
    name: z.string().min(1).max(120),
    domain: z.string().max(120).nullable(),
    industry: z.string().max(120).nullable(),
    tagline: z.string().max(240).nullable(),
    description: z.string().max(400).nullable(),
    headquarters: z.string().max(140).nullable(),
    employeeCount: z.number().int().nonnegative().nullable(),
    companySize: z.string().max(60).nullable(),
    followers: z.number().int().nonnegative().nullable(),
    ticker: z.string().max(20).nullable(),
    linkedinSlug: z.string().max(120).nullable(),
    linkedinUrl: z.string().max(300).nullable(),
    techStack: z.array(z.string().max(60)).max(15).default([]),
    specialties: z.array(z.string().max(80)).max(10).default([]),
    recentPosts: z.array(MonidCompanyPostSchema).max(3).default([]),
    sources: z.array(z.string().max(80)).max(6).default([]),
    cached: z.boolean().default(false)
  })
  .strict()
export type MonidCompanySnapshot = z.infer<typeof MonidCompanySnapshotSchema>

export const MonidMeetingPrepResultSchema = z
  .object({
    ok: z.boolean(),
    subject: z.string().max(240),
    generatedAtIso: z.string().max(40),
    company: MonidCompanySnapshotSchema.nullable(),
    people: z.array(MonidPersonSnapshotSchema).max(12),
    estimatedCostUsd: z.number().nonnegative(),
    error: z.string().max(240).optional()
  })
  .strict()
export type MonidMeetingPrepResult = z.infer<typeof MonidMeetingPrepResultSchema>

export const MonidStatusSchema = z
  .object({
    configured: z.boolean(),
    enabled: z.boolean(),
    autoSecondBrain: z.boolean(),
    vaultSyncFolder: z.string().max(400),
    workspaceName: z.string().max(120).nullable(),
    balanceUsd: z.number().nonnegative().nullable(),
    heldUsd: z.number().nonnegative().nullable(),
    error: z.string().max(200).optional(),
    /** Set by a save that stored nothing: `error` is then about the typed key, not about the stored one. */
    notSaved: z.boolean().optional()
  })
  .strict()
export type MonidStatus = z.infer<typeof MonidStatusSchema>

export const MonidSecondBrainSyncRequestSchema = z
  .object({
    prep: MonidMeetingPrepResultSchema
  })
  .strict()
export type MonidSecondBrainSyncRequest = z.infer<typeof MonidSecondBrainSyncRequestSchema>

export const MonidSecondBrainSyncResultSchema = z
  .object({
    ok: z.boolean(),
    foundationPeoplePaths: z.array(z.string().max(260)).max(12).default([]),
    vaultNotePath: z.string().max(400).nullable().default(null),
    error: z.string().max(240).optional()
  })
  .strict()
export type MonidSecondBrainSyncResult = z.infer<typeof MonidSecondBrainSyncResultSchema>
