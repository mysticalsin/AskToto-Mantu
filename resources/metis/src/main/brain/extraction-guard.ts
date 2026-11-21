/**
 * A meeting extraction that cannot be read is not replaced.
 * Undecryptable bytes stay where they are. A file that is not valid JSON is copied aside.
 * JSON that is not an extraction is renamed aside, and only then may a new file be written.
 */
import { randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, open, readFile, rename } from 'node:fs/promises'
import { dirname } from 'node:path'
import { decodeSavedResult } from '../transcripts'

async function syncFileAndDir(file: string): Promise<void> {
  const handle = await open(file, 'r+')
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
  if (process.platform === 'win32') return
  const directory = await open(dirname(file), 'r')
  try {
    await directory.sync()
  } finally {
    await directory.close()
  }
}

async function copyAside(path: string): Promise<void> {
  const dest = `${path}.corrupt`
  try {
    await copyFile(path, dest, constants.COPYFILE_EXCL)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return
    throw error
  }
  await syncFileAndDir(dest)
}

async function renameAside(path: string): Promise<void> {
  const dest = `${path}.corrupt-${randomBytes(3).toString('hex')}`
  await rename(path, dest)
  await syncFileAndDir(dest)
}

export async function quarantineThenWriteExtraction(
  path: string,
  acceptable: (value: unknown) => boolean,
  writeNext: () => Promise<void>
): Promise<void> {
  let bytes: Buffer
  try {
    bytes = await readFile(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      await writeNext()
      return
    }
    throw error
  }
  const decoded = decodeSavedResult(bytes)
  if (!decoded.ok) return
  let value: unknown
  try {
    value = JSON.parse(decoded.text)
  } catch {
    await copyAside(path)
    return
  }
  if (!acceptable(value)) {
    await renameAside(path)
  }
  await writeNext()
}
