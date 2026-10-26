import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'

/**
 * The automatic speech backup's persisted schedule (LS-2). Content-free: an identity, a resume nonce, counters, a
 * time and an error kind. No path, URL, transcript or account detail ever enters it. It is install-scoped
 * model-pack bookkeeping, not owner data, and an erasure leaves it exactly as it leaves `speech-packs`.
 */
const ERROR_KINDS = ['offline', 'disk', 'tamper', 'captive', 'http', 'cancelled', 'policy'] as const
export type SpeechBackupErrorKind = (typeof ERROR_KINDS)[number]

const SpeechBackupStateSchema = z
  .object({
    schema: z.literal(1),
    manifestIdentity: z.string().min(1).max(256).nullable(),
    /** The engine's resume nonce on lean: a partial written under it in an earlier launch resumes. */
    resumeScope: z.string().min(1).max(128),
    attempts: z.number().int().min(0).max(1_000_000),
    nextAttemptAt: z.number().int().min(0).nullable(),
    lastErrorKind: z.enum(ERROR_KINDS).nullable(),
    consecutiveTamper: z.number().int().min(0).max(1_000_000),
    userDisabled: z.boolean()
  })
  .strict()

export type SpeechBackupState = z.infer<typeof SpeechBackupStateSchema>

export function speechBackupStatePath(userDataDir: string): string {
  return join(userDataDir, 'speech-backup-state.json')
}

export function freshBackupState(newScope: () => string = randomUUID): SpeechBackupState {
  return {
    schema: 1,
    manifestIdentity: null,
    resumeScope: newScope(),
    attempts: 0,
    nextAttemptAt: null,
    lastErrorKind: null,
    consecutiveTamper: 0,
    userDisabled: false
  }
}

export interface SpeechBackupStateStore {
  /** A missing, unreadable or invalid file reads as a fresh state with a new resume scope (so any partial is discarded). */
  load(): Promise<SpeechBackupState>
  /** Validates, then writes to a temporary file and renames it into place. Writes are serialised. */
  save(state: SpeechBackupState): Promise<void>
}

export function createSpeechBackupStateStore(
  filePath: string,
  deps: { newScope?: () => string } = {}
): SpeechBackupStateStore {
  let chain: Promise<unknown> = Promise.resolve()
  const read = async (): Promise<SpeechBackupState> => {
    try {
      const parsed = SpeechBackupStateSchema.safeParse(JSON.parse(await readFile(filePath, 'utf8')))
      if (parsed.success) return parsed.data
    } catch {
      // Unreadable or unparsable: fall through to a fresh state.
    }
    return freshBackupState(deps.newScope)
  }
  return {
    load: () => chain.then(read, read),
    async save(state) {
      const safe = SpeechBackupStateSchema.parse(state)
      const next = chain.then(async () => {
        await mkdir(dirname(filePath), { recursive: true })
        const tmp = `${filePath}.tmp`
        try {
          await writeFile(tmp, JSON.stringify(safe), { encoding: 'utf8', mode: 0o600 })
          await rename(tmp, filePath)
        } catch (error) {
          await rm(tmp, { force: true }).catch(() => undefined)
          throw error
        }
      })
      chain = next.catch(() => undefined)
      await next
    }
  }
}
