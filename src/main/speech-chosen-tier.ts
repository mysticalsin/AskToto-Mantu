/** The Whisper size a person picked. Without it the runtime would load the largest one on disk. */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const marker = (root: string): string => join(root, '.chosen-tier')

export function readChosenTier(root: string): string | null {
  try {
    return readFileSync(marker(root), 'utf8').trim() || null
  } catch {
    return null
  }
}

export function writeChosenTier(root: string, tierId: string | null): void {
  if (tierId === null) return rmSync(marker(root), { force: true })
  mkdirSync(root, { recursive: true })
  writeFileSync(marker(root), `${tierId}\n`, 'utf8')
}

export function chosenTierFirst<T extends string>(installed: T[], root: string): T[] {
  const chosen = readChosenTier(root)
  return [...installed].sort((a, b) => Number(b === chosen) - Number(a === chosen))
}
