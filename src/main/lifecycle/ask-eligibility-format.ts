import { dialog, type BrowserWindow } from 'electron'
import type { createExportService } from '../features/export/export-service'

export type RecapPdfExportResult = Awaited<ReturnType<ReturnType<typeof createExportService>['exportFile']>>

export function formatRecapPdfExportResult(result: RecapPdfExportResult) {
  if (result.ok) return { ok: true as const, path: result.receipt.destination, receipt: result.receipt }
  return 'cancelled' in result
    ? { ok: false as const, cancelled: true as const }
    : { ok: false as const, error: result.error }
}

export async function confirmProfileRecoveryDialog(win: BrowserWindow | null): Promise<boolean> {
  const dialogOpts = {
    type: 'warning' as const,
    title: 'Create a new local profile?',
    message: 'Métis cannot unlock your existing encrypted profile.',
    detail:
      'Métis will preserve the existing encrypted settings, API keys, and sign-in cache in a hidden recovery folder inside its data folder and set any saved voice memos aside, then start a fresh local profile. Nothing is deleted. Restore Keychain access later and the archived files can be put back to recover the old profile.',
    buttons: ['Create new local profile', 'Cancel'],
    defaultId: 1,
    cancelId: 1
  }
  const { response } = win ? await dialog.showMessageBox(win, dialogOpts) : await dialog.showMessageBox(dialogOpts)
  return response === 0
}
