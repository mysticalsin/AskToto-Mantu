import type { QaHarness } from './qa-harness'

export interface QaHarnessEnv {
  isPackaged: boolean
  flag: string | undefined
}

export async function loadQaHarness(
  _env: QaHarnessEnv,
  _load?: () => Promise<{ createQaHarness(): QaHarness }>
): Promise<QaHarness | null> {
  return null
}
