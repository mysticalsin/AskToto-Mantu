/** Forge checks for the packaged speech-pack verifier. No new dependencies. */

export class InfrastructureError extends Error {
  readonly infrastructure = true
  constructor(message: string) {
    super(message)
    this.name = 'InfrastructureError'
  }
}

/**
 * Run `fn` once. A timeout is an infrastructure error: retry that once, then surface it as
 * infrastructure rather than as a product failure. Any other rejection is not retried.
 */
export async function withInfraRetry<T>(fn: () => Promise<T>, budgetMs: number): Promise<T> {
  const once = async (): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        fn(),
        new Promise<T>((_, reject) => {
          timer = setTimeout(() => reject(new InfrastructureError('timeout')), budgetMs)
        })
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
  try {
    return await once()
  } catch (error) {
    if (!(error instanceof InfrastructureError)) throw error
    try {
      return await once()
    } catch (again) {
      if (again instanceof InfrastructureError) {
        throw new InfrastructureError('timeout counted as an infrastructure error after one retry')
      }
      throw again
    }
  }
}
