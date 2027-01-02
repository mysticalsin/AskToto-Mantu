/** Replays the last request as it was. A transcript replaces the old one when a better one exists since. */
export function replayAsk<R extends { transcript?: string; bypassCache?: boolean }>(
  run: (request: R, kind: 'retry') => string,
  last: R | null | undefined,
  transcript?: string
): string {
  if (!last) return ''
  return run(
    { ...last, ...(typeof transcript === 'string' && transcript ? { transcript } : {}), bypassCache: true },
    'retry'
  )
}
