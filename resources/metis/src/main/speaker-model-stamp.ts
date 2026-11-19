/**
 * The identity of the installed voice model, as the checksum of embedding.onnx. A voiceprint only means something to
 * the model that made it, so every stored print carries this stamp and is used only while it still matches.
 * The checksum is the one scripts/fetch-speaker-model.mjs pins; an installed file that differs yields no stamp, so
 * nothing is learned from or matched against an unknown model.
 */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'

export const PINNED_EMBEDDING_SHA256 = '357a834f702b80161e5b981182c038e18553c1f2ca752ed6cec2052365d4129b'

const stamps = new Map<string, Promise<string | null>>()

/** The model file's checksum when it is the pinned one, else null (missing, unreadable or another model).
 *  Hashed once per path and remembered; an answer of null is not remembered, so a model provisioned later is seen. */
export function modelStamp(path: string, pinned: string = PINNED_EMBEDDING_SHA256): Promise<string | null> {
  const key = `${pinned}:${path}`
  const known = stamps.get(key)
  if (known) return known
  const pending = readFile(path)
    .then((bytes) => {
      const sha = createHash('sha256').update(bytes).digest('hex')
      return sha === pinned ? sha : null
    })
    .catch(() => null)
    .then((sha) => {
      if (!sha) stamps.delete(key)
      return sha
    })
  stamps.set(key, pending)
  return pending
}
