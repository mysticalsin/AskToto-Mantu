/** A decode ended on purpose: the meeting ended, somebody objected, or the model was removed. */
export class ParakeetCancelledError extends Error {
  constructor() {
    super('Parakeet processing was cancelled.')
    this.name = 'ParakeetCancelledError'
  }
}

/** For a speech feed: such a decode is answered with no words. Any other failure stays a failure. */
export function wordsUnlessCancelled(decode: Promise<string>): Promise<string> {
  return decode.catch((error: unknown) => {
    if (error instanceof Error && error.name === 'ParakeetCancelledError') return ''
    throw error
  })
}
