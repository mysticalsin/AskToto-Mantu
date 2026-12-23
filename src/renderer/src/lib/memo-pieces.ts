/**
 * A long memo is decoded in pieces, one at a time, and only the text is kept. A piece that fails (a slow PC still
 * loading the model) keeps its audio, up to a few pieces, for one more try at the end.
 */
const HELD_PIECES_MAX = 4

export function createMemoPieces(
  decode: (samples: Float32Array) => Promise<{ text: string; failed: boolean }>,
  alive: () => boolean
): { add(samples: Float32Array): void; finish(): Promise<{ text: string; missing: boolean }> } {
  const texts: string[] = []
  const held: Array<{ at: number; samples: Float32Array }> = []
  let dropped = false
  let queue: Promise<void> = Promise.resolve()

  const attempt = async (at: number, samples: Float32Array): Promise<boolean> => {
    const { text, failed } = await decode(samples)
    texts[at] = text
    return !text && failed
  }

  return {
    add(samples) {
      const at = texts.push('') - 1
      queue = queue.then(async () => {
        if (!alive() || !(await attempt(at, samples))) return
        if (held.length < HELD_PIECES_MAX) held.push({ at, samples })
        else dropped = true
      })
    },
    async finish() {
      await queue
      for (const piece of held.splice(0)) {
        if (!alive()) break
        if (await attempt(piece.at, piece.samples)) dropped = true
      }
      return { text: texts.filter(Boolean).join(' '), missing: dropped }
    }
  }
}
