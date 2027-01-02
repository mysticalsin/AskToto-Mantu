import { z } from 'zod'

/** Shown when no company is known. Display text only: never looked up as a company. */
export const UNKNOWN_COMPANY = 'External contact'

export const ExternalPreBriefAttendeeSchema = z.object({
  name: z.string().min(1).max(120),
  role: z.string().max(120).nullable(),
  domain: z.string().min(1).max(120),
  headline: z.string().max(240).nullable().optional(),
  seniority: z.string().max(80).nullable().optional(),
  linkedinUrl: z.string().max(300).nullable().optional(),
  pastRole: z.string().max(180).nullable().optional()
})

export const ExternalPreBriefCompanySnapshotSchema = z.object({
  industry: z.string().max(120).nullable(),
  companySize: z.string().max(60).nullable(),
  headquarters: z.string().max(140).nullable(),
  linkedinUrl: z.string().max(300).nullable(),
  techStack: z.array(z.string().max(60)).max(6).default([]),
  latestPost: z.string().max(240).nullable()
})

export const ExternalPreBriefDealSchema = z.object({
  name: z.string().min(1).max(160),
  stage: z.string().max(80)
})

export const ExternalPreBriefLastMeetingSchema = z.object({
  date: z.string().max(40),
  recap: z.string().min(1).max(200),
  followUps: z.array(z.string().min(1).max(200)).max(4)
})

export const ExternalPreBriefMemoSchema = z.object({
  id: z.string().min(1).max(120),
  title: z.string().min(1).max(120),
  snippet: z.string().min(1).max(180)
})

export const ExternalPreBriefTemplateSchema = z.object({
  id: z.string().min(1).max(80),
  name: z.string().min(1).max(80)
})

export const ExternalPreBriefPayloadSchema = z.object({
  meetingKey: z.string().min(1).max(300),
  subject: z.string().min(1).max(240),
  startIso: z.string().min(1).max(64),
  minutesUntil: z.number().int().min(0).max(60),
  company: z.string().min(1).max(120),
  externalDomains: z.array(z.string().min(1).max(120)).max(20),
  attendees: z.array(ExternalPreBriefAttendeeSchema).max(12),
  deals: z.array(ExternalPreBriefDealSchema).max(4),
  lastMeeting: ExternalPreBriefLastMeetingSchema.nullable(),
  win: z.string().min(1).max(240).nullable(),
  fallbackLine: z.string().min(1).max(180).nullable(),
  suggestedTemplate: ExternalPreBriefTemplateSchema.nullable().optional(),
  filingTarget: z.string().max(120).nullable().optional(),
  recentMemos: z.array(ExternalPreBriefMemoSchema).max(2).optional(),
  companySnapshot: ExternalPreBriefCompanySnapshotSchema.nullable().optional()
})

export type ExternalPreBriefPayload = z.infer<typeof ExternalPreBriefPayloadSchema>
