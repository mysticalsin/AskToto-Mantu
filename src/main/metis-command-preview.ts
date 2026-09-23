import type { DesktopActionRequest } from '@shared/desktop-actions'
import type { CommandPreview } from './command-control'

/** Fixed, reviewable approval copy. No transcript or model-generated text reaches this preview. */
export function metisCommandPreview(
  request: DesktopActionRequest,
  platform: NodeJS.Platform = process.platform
): CommandPreview | null {
  if (request.id !== 'desktop.open_notes') return null
  if (platform === 'darwin') return { action: 'Open Notes', target: 'Apple Notes' }
  if (platform === 'win32') return { action: 'Open Notes', target: 'Windows Notepad' }
  return null
}
