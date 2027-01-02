/**
 * Work that reads a whole long meeting, written as a generator that yields between small pieces, so the main process
 * can serve windows in between. `allAtOnce` is for callers that must answer now.
 */
export type Steps<T> = Generator<void, T, unknown>

/** The longest stretch before the main process gets a turn. */
const SLICE_MS = 16

export function allAtOnce<T>(steps: Steps<T>): T {
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
  }
}

export async function inSteps<T>(steps: Steps<T>): Promise<T> {
  let since = performance.now()
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
    if (performance.now() - since < SLICE_MS) continue
    await new Promise((resolve) => setImmediate(resolve))
    since = performance.now()
  }
}
