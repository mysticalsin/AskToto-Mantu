import { createQaHarness, type QaHarness } from './qa-harness'

export interface QaHarnessEnv {
  isPackaged: boolean
  /** The value of the harness environment flag; only the exact string `1` turns it on. */
  flag: string | undefined
}

/**
 * The QA harness exists only in an unpackaged build started with the flag. The main process is bytecode built, so the
 * module is imported statically and may ship; this gate is what keeps it unreachable: in every other case no harness
 * is created and none of its channels is registered. `create` is a test seam.
 */
export function loadQaHarness(env: QaHarnessEnv, create: () => QaHarness = createQaHarness): QaHarness | null {
  if (env.isPackaged || env.flag !== '1') return null
  return create()
}
