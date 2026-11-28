/** How long to wait for the operating system to open a path before telling the person it did not. */
export const OPEN_PATH_WAIT_MS = 4_000

export const OPEN_PATH_UNANSWERED = 'This could not be opened on this computer.'

/**
 * shell.openPath can stay pending when the system opener never answers. The button then looks dead.
 * A late answer after the deadline is ignored.
 */
export function openPathWithDeadline(
  openPath: (path: string) => Promise<string>,
  path: string,
  waitMs = OPEN_PATH_WAIT_MS
): Promise<string> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (value: string): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    const timer = setTimeout(() => finish(OPEN_PATH_UNANSWERED), waitMs)
    void Promise.resolve()
      .then(() => openPath(path))
      .then(
        (err) => finish(err || ''),
        () => finish(OPEN_PATH_UNANSWERED)
      )
  })
}
