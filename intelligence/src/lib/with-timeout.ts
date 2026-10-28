/**
 * Reject if `p` has not settled within `ms`. The timer is always cleared, so a fast result leaves
 * nothing pending. Used so a hung host read ends in an error state the user can retry, not a spinner
 * that never stops.
 */
export class TimeoutError extends Error {
  constructor(label: string, ms: number) {
    super(`${label} timed out after ${ms}ms`)
    this.name = 'TimeoutError'
  }
}

export async function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      p,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new TimeoutError(label, ms)), ms)
      })
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}
