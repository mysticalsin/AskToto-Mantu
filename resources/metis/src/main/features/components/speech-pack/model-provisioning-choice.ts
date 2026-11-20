/**
 * Persisted disclosure and opt-out for the default speech download.
 * Lives inside the speech-pack root, which is already the disclosed model directory.
 */
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'

const ChoiceSchema = z
  .object({
    schema: z.literal(1),
    disclosureShown: z.boolean(),
    declined: z.boolean(),
    userPaused: z.boolean()
  })
  .strict()

export type ProvisioningChoice = z.infer<typeof ChoiceSchema>

const EMPTY: ProvisioningChoice = { schema: 1, disclosureShown: false, declined: false, userPaused: false }

export type ProvisioningAdmissionBlock = 'declined' | 'user-paused'

/** The one gate every automatic admission reads. A decline or a user pause blocks the next launch. */
export function provisioningAdmissionBlock(choice: ProvisioningChoice): ProvisioningAdmissionBlock | null {
  if (choice.declined) return 'declined'
  if (choice.userPaused) return 'user-paused'
  return null
}

export function provisioningChoicePath(rootDir: string): string {
  return join(rootDir, '.provisioning-choice.json')
}

export async function readProvisioningChoice(rootDir: string): Promise<ProvisioningChoice> {
  try {
    const parsed = ChoiceSchema.safeParse(JSON.parse(await readFile(provisioningChoicePath(rootDir), 'utf8')))
    return parsed.success ? parsed.data : EMPTY
  } catch {
    return EMPTY
  }
}

export async function writeProvisioningChoice(
  rootDir: string,
  patch: Partial<Pick<ProvisioningChoice, 'disclosureShown' | 'declined' | 'userPaused'>>
): Promise<void> {
  const next = ChoiceSchema.parse({ ...(await readProvisioningChoice(rootDir)), ...patch, schema: 1 })
  const path = provisioningChoicePath(rootDir)
  const tmp = `${path}.tmp`
  try {
    await mkdir(rootDir, { recursive: true, mode: 0o700 })
    const info = await lstat(rootDir)
    if (!info.isDirectory()) throw new Error('Speech provisioning choice path is not a directory')
    await writeFile(tmp, JSON.stringify(next), { encoding: 'utf8', mode: 0o600 })
    await rename(tmp, path)
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => undefined)
    throw error
  }
}
