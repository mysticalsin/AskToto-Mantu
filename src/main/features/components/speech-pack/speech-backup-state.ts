import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { BACKUP_ERROR_KINDS, type SpeechBackupErrorKind } from '../../../infra/scheduler/speech-backup-schedule'

/**
 * The automatic speech backup's persisted schedule (LS-2). Content-free: an identity, a resume nonce, counters, a
 * time and an error kind. No path, URL, transcript or account detail ever enters it. It is install-scoped
 * model-pack bookkeeping, not owner data, and an erasure leaves it exactly as it leaves `speech-packs`.
 */
export type { SpeechBackupErrorKind }

const SpeechBackupStateSchema = z
  .object({
    schema: z.literal(1),
    manifestIdentity: z.string().min(1).max(256).nullable(),
    /** The engine's resume nonce on lean: a partial written under it in an earlier launch resumes. */
    resumeScope: z.string().min(1).max(128),
    attempts: z.number().int().min(0).max(1_000_000),
    nextAttemptAt: z.number().int().min(0).nullable(),
    lastErrorKind: z.enum(BACKUP_ERROR_KINDS).nullable(),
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

export class SpeechBackupStateUnreadableError extends Error {
  constructor() {
    super('speech backup state is unreadable')
    this.name = 'SpeechBackupStateUnreadableError'
  }
}

export interface SpeechBackupStateStore {
  /**
   * Only a missing file (ENOENT) reads as a fresh state with a new resume scope. Any other read or parse failure rejects
   * with SpeechBackupStateUnreadableError and the store then refuses to save, so the file is left untouched.
   */
  load(): Promise<SpeechBackupState>
  /** Validates, then writes to a temporary file and renames it into place. Writes are serialised. */
  save(state: SpeechBackupState): Promise<void>
}

/** Windows refuses a replace while a reader still has the destination open (EPERM/EBUSY). */
async function renameReplacing(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(from, to)
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if ((code !== 'EPERM' && code !== 'EBUSY') || attempt >= 4) throw error
      await new Promise((resolve) => setTimeout(resolve, 40 * 2 ** attempt))
    }
  }
}

export function createSpeechBackupStateStore(
  filePath: string,
  deps: { newScope?: () => string } = {}
): SpeechBackupStateStore {
  let chain: Promise<unknown> = Promise.resolve()
  // Once a load failed for any reason but a missing file, the stored choice (e.g. "turn off backup") is unknown:
  // this launch never overwrites the file.
  let unreadable = false
  const read = async (): Promise<SpeechBackupState> => {
    let text: string
    try {
      text = await readFile(filePath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return freshBackupState(deps.newScope)
      unreadable = true
      throw new SpeechBackupStateUnreadableError()
    }
    try {
      const parsed = SpeechBackupStateSchema.safeParse(JSON.parse(text))
      if (parsed.success) return parsed.data
    } catch {
      // Unparsable: handled below.
    }
    unreadable = true
    throw new SpeechBackupStateUnreadableError()
  }
  return {
    load: () => chain.then(read, read),
    async save(state) {
      const safe = SpeechBackupStateSchema.parse(state)
      const next = chain.then(async () => {
        if (unreadable) throw new SpeechBackupStateUnreadableError()
        await mkdir(dirname(filePath), { recursive: true })
        const tmp = `${filePath}.tmp`
        try {
          await writeFile(tmp, JSON.stringify(safe), { encoding: 'utf8', mode: 0o600 })
          await renameReplacing(tmp, filePath)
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
