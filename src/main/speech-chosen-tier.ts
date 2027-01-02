/** The Whisper size a person picked. Without it the runtime would load the largest one on disk. */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const marker = (root: string): string => join(root, '.chosen-tier')

export async function readChosenTier(root: string): Promise<string | null> {
  try {
    return (await readFile(marker(root), 'utf8')).trim() || null
  } catch {
    return null
  }
}

export async function writeChosenTier(root: string, tierId: string | null): Promise<void> {
  if (tierId === null) return rm(marker(root), { force: true })
  await mkdir(root, { recursive: true })
  await writeFile(marker(root), `${tierId}\n`, 'utf8')
}

export async function chosenTierFirst<T extends string>(installed: T[], root: string): Promise<T[]> {
  const chosen = await readChosenTier(root)
  return [...installed].sort((a, b) => Number(b === chosen) - Number(a === chosen))
}
