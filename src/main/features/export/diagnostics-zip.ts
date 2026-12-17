/**
 * diagnostics-zip.ts (signature stub: the fail-first tests compile against this and fail until the next commit).
 */
import type { FeedbackReport } from '@shared/feedback-contract'
import type { RedactionCounts } from './diagnostics-redaction'

export interface ZipEntry {
  name: string
  data: Buffer | string
  mtime?: Date
}

export const DIAGNOSTICS_ZIP_FILE_TAIL_BYTES = 8 * 1024 * 1024
export const DIAGNOSTICS_ZIP_TOTAL_BYTES = 24 * 1024 * 1024
export const DIAGNOSTICS_ZIP_MAX_BYTES = 10 * 1024 * 1024

export function isSafeZipName(_name: string): boolean {
  throw new Error('not implemented')
}

export function buildZip(_entries: ZipEntry[], _opts: { maxTotalBytes?: number } = {}): Buffer {
  throw new Error('not implemented')
}

export function diagnosticsZipName(_ticketId: string): string {
  throw new Error('not implemented')
}

export interface DiagnosticsZipInput {
  files: { name: string; bytes: Buffer }[]
  redactions: Record<string, RedactionCounts>
  app: { version: string; platform: string; arch: string; packaged: boolean }
  report: { reportId: string; ticketId: string; kind: string; createdAt: string; crash: FeedbackReport['crash'] }
  now?: () => Date
}

export interface DiagnosticsZipLimits {
  fileTailBytes?: number
  totalBytes?: number
  maxZipBytes?: number
}

export interface DiagnosticsZip {
  name: string
  bytes: Buffer
  entries: { name: string; bytes: number; redactions: number; truncated: boolean }[]
  note: string | null
}

export function buildDiagnosticsZip(
  _input: DiagnosticsZipInput,
  _limits: DiagnosticsZipLimits = {}
): DiagnosticsZip | null {
  throw new Error('not implemented')
}
