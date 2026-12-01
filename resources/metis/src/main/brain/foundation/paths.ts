import { join } from 'node:path'
import { memoryAccess } from '../../memory-partition/memory-access'

/** The partition root when the meetings folder is set. Never resolves a machine path itself. */
export function foundationRoot(settings: { meetingsFolder?: string }): string | null {
  const folder = settings.meetingsFolder?.trim() ?? ''
  if (!folder) return null
  const access = memoryAccess()
  if (access.status !== 'ok') return null
  return join(folder, access.relRoot)
}
