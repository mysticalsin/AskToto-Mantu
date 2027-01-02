import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

export const sha256Of = (content: string | Buffer): string => createHash('sha256').update(content).digest('hex')

/** What PowerShell prints about the file it is asked about. The test says who may write; the content is the file's own,
 *  read when the answer is given. A `sha256` in what the test says stands for an answer about other content. */
export function aclAnswer(said: string, options: unknown): string {
  const path = (options as { env?: Record<string, string> } | undefined)?.env?.METIS_ACL_PATH
  try {
    return JSON.stringify({ sha256: sha256Of(readFileSync(path!)), ...JSON.parse(said) })
  } catch {
    return said // not an answer about permissions, or no file is there
  }
}
