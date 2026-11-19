import type { QaHarness } from './qa-harness'

export interface QaHarnessEnv {
  isPackaged: boolean
  /** The value of the harness environment flag; only the exact string `1` turns it on. */
  flag: string | undefined
}

/**
 * The QA harness exists only in an unpackaged build started with the flag. In every other case the module is never
 * imported, so a packaged build registers none of its channels. `load` is a test seam that stands in for the import.
 */
export async function loadQaHarness(
  env: QaHarnessEnv,
  load: () => Promise<{ createQaHarness(): QaHarness }> = () => import('./qa-harness')
): Promise<QaHarness | null> {
  if (env.isPackaged || env.flag !== '1') return null
  return (await load()).createQaHarness()
}
