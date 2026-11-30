/**
 * Fire-and-forget work in the main process. `void` on a promise that later rejects is an
 * unhandledRejection, and this process records that as a crash.
 */
export function settleFireAndForget(work: Promise<unknown>): void {
  void work.catch(() => undefined)
}
