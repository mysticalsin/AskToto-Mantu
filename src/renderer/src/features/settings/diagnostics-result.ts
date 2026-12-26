import type { DiagnosticsPreviewFile, DiagnosticsPreviewResult } from '@shared/export-types'
import type { DiagnosticsExportResult, ExportReceipt } from '@shared/ipc'

/** Shown when a preview or export throws, or comes back without a usable message. */
export const PREVIEW_FAILED = 'Could not preview diagnostics.'
export const EXPORT_FAILED = 'Could not export diagnostics.'

/** The text of a danger line. Blank, non-text, and non-Error throws use `fallback`. */
export function diagnosticsFailure(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  const text = raw.trim()
  return text || fallback
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function countable(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

/** Fields the preview list reads. One unreadable file fails the whole preview instead of throwing mid-render. */
function previewFileOk(file: unknown): file is DiagnosticsPreviewFile {
  if (!isRecord(file) || !isRecord(file.redactions)) return false
  return (
    typeof file.name === 'string' &&
    file.name.trim() !== '' &&
    countable(file.bytes) &&
    countable(file.redactions.total) &&
    typeof file.text === 'string'
  )
}

/** The notice prints `destination`. A non-string prints the raw value or crashes the section. */
function receiptOk(value: unknown): value is ExportReceipt {
  return isRecord(value) && typeof value.destination === 'string'
}

export function previewResult(value: unknown): DiagnosticsPreviewResult {
  if (!isRecord(value)) return { ok: false, error: PREVIEW_FAILED }
  if (value.ok === false) return { ok: false, error: diagnosticsFailure(value.error, PREVIEW_FAILED) }
  const files = value.files
  if (
    value.ok === true &&
    Array.isArray(files) &&
    files.every(previewFileOk) &&
    countable(value.totalBytes) &&
    countable(value.totalRedactions)
  ) {
    const shown = files.map((file) => ({ ...file, textTruncated: file.textTruncated === true }))
    return { ok: true, files: shown, totalBytes: value.totalBytes, totalRedactions: value.totalRedactions }
  }
  return { ok: false, error: PREVIEW_FAILED }
}

export function exportResult(value: unknown): DiagnosticsExportResult {
  if (!isRecord(value)) return { ok: false, error: EXPORT_FAILED }
  if (value.ok === true) {
    if (isRecord(value.receipt) && !receiptOk(value.receipt)) return { ok: false, error: EXPORT_FAILED }
    const result: DiagnosticsExportResult = { ok: true }
    if (typeof value.path === 'string') result.path = value.path
    if (countable(value.files)) result.files = value.files
    if (receiptOk(value.receipt)) result.receipt = value.receipt
    return result
  }
  if (value.cancelled === true) return { ok: false, cancelled: true }
  return { ok: false, error: diagnosticsFailure(value.error, EXPORT_FAILED) }
}
