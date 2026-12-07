/**
 * After Microsoft sign-in the session is already saved. Account-switch cleanup and enrolment
 * still run, but they must not hold the sign-in reply: a clearer that never settles leaves the
 * wall on "Waiting for your browser…" after the browser has already finished.
 */

/** How long sign-in will wait for the post-auth handoff before answering the renderer anyway. */
export const POST_AUTH_HANDOFF_MS = 2_000

export function handoffAfterSignIn(
  work: () => Promise<unknown>,
  wait: (ms: number) => Promise<void> = (ms) =>
    new Promise((resolve) => {
      setTimeout(resolve, ms)
    }),
  budgetMs = POST_AUTH_HANDOFF_MS
): Promise<void> {
  const pending = Promise.resolve()
    .then(work)
    .then(
      () => undefined,
      () => undefined
    )
  return Promise.race([pending, wait(budgetMs)])
}
