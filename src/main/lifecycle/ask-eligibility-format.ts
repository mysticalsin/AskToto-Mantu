import type { createExportService } from '../features/export/export-service'

export type RecapPdfExportResult = Awaited<ReturnType<ReturnType<typeof createExportService>['exportFile']>>

export function formatRecapPdfExportResult(result: RecapPdfExportResult) {
  if (result.ok) return { ok: true as const, path: result.receipt.destination, receipt: result.receipt }
  return 'cancelled' in result
    ? { ok: false as const, cancelled: true as const }
    : { ok: false as const, error: result.error }
}
