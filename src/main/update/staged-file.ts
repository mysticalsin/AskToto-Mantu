import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { hashFileInto } from '../infra/storage/file-digest'

export async function stagedFileSize(path: string): Promise<number | null> {
  try {
    const s = await stat(path)
    return s.isFile() ? s.size : null
  } catch {
    return null
  }
}

/** Read in blocks (the installer is large); the feed's sha512 is base64. */
export async function stagedFileSha512Base64(path: string): Promise<string> {
  const hash = createHash('sha512')
  await hashFileInto(hash, path)
  return hash.digest('base64')
}
