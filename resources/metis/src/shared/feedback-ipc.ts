/** Feedback IPC channels and the renderer-facing shapes. The renderer never supplies a path, URL or bytes. */
import { z } from 'zod'
import { FEEDBACK_KINDS, FEEDBACK_TEXT_MAX_CHARS, FEEDBACK_UUID_V4, type FeedbackKind } from './feedback-contract'

export const FEEDBACK_IPC = {
  begin: 'feedback:begin',
  preview: 'feedback:preview',
  send: 'feedback:send',
  save: 'feedback:save',
  cancel: 'feedback:cancel',
  crashOffer: 'feedback:crash-offer',
  crashAck: 'feedback:crash-ack',
  open: 'feedback:open'
} as const

export const FeedbackDraftInputSchema = z.strictObject({
  draftId: z.string().regex(FEEDBACK_UUID_V4),
  kind: z.enum(FEEDBACK_KINDS),
  text: z.string().min(1).max(FEEDBACK_TEXT_MAX_CHARS),
  includeLogs: z.boolean(),
  includeScreenshot: z.boolean()
})

export interface FeedbackDraftInput {
  draftId: string
  kind: FeedbackKind
  text: string
  includeLogs: boolean
  includeScreenshot: boolean
}

export interface FeedbackPreviewFile {
  name: string
  bytes: number
  sha256: string
  redactions: number
  /** Scrubbed file bytes. The same text the report would attach. */
  text?: string
}

export interface FeedbackPreview {
  sha256: string
  bytes: number
  kind: FeedbackKind
  text: string
  files: FeedbackPreviewFile[]
  screenshot: { width: number; height: number; bytes: number; base64: string } | null
  totalBytes: number
  /** Why the report is smaller than requested. Null when the send limit cut nothing. */
  limitNote: string | null
}

export type FeedbackPreviewResult = ({ ok: true } & FeedbackPreview) | { ok: false; error: string }

export interface FeedbackSendResult {
  ok: boolean
  status: 'sent' | 'queued' | 'saved' | 'cancelled'
  error?: string
  ticketId?: string
  delivery?: 'operator' | 'outlook-desktop-eml' | 'outlook-web' | 'mailto'
  attachedLogName?: string
  attachedLogFiles?: number
  attachedLogBytes?: number
  outlookWebUrl?: string
  mailtoUrl?: string
  copyText?: string
}

export interface FeedbackCrashOffer {
  offer: boolean
  kind?: 'crash'
}

export interface FeedbackAvailability {
  transport: 'operator' | 'email' | 'none'
}

export interface FeedbackBeginResult {
  ok: boolean
  draftId?: string
  availability: FeedbackAvailability
  error?: string
}

export interface FeedbackOpenHint {
  kind?: 'bug' | 'crash'
}
