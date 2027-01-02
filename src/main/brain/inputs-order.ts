/** Reading order: the newest meeting first. A meeting file starts with its date; anything else uses its change time. */
export function newestFirst<T extends { key: string; changedAtMs?: number }>(sources: readonly T[]): T[] {
  const when = (x: T): string =>
    /(\d{4}-\d{2}-\d{2}[_T-]?\d*)/.exec(x.key)?.[1] ?? new Date(x.changedAtMs ?? 0).toISOString()
  return [...sources].sort((a, b) => when(b).localeCompare(when(a)))
}
