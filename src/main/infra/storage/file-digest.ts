import { createHash, type Hash } from 'node:crypto'
import { open } from 'node:fs/promises'

const BLOCK_BYTES = 256 * 1024

/**
 * Adds a whole file to a hash through one block of memory that is used again and again. A read stream makes a new
 * block for every 64 KB: for a speech model of 160 to 670 MB that garbage held up the main process of a weak PC for
 * more than a second after each start.
 */
export async function hashFileInto(hash: Hash, path: string): Promise<void> {
  const file = await open(path, 'r')
  try {
    const block = Buffer.allocUnsafeSlow(BLOCK_BYTES)
    for (;;) {
      const { bytesRead } = await file.read(block, 0, BLOCK_BYTES, null)
      if (bytesRead === 0) return
      hash.update(block.subarray(0, bytesRead))
    }
  } finally {
    await file.close()
  }
}

/** Hex SHA-256 of a file of any size. */
export async function sha256OfFile(path: string): Promise<string> {
  const hash = createHash('sha256')
  await hashFileInto(hash, path)
  return hash.digest('hex')
}
