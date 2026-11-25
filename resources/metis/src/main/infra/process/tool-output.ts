/**
 * tool-output.ts: runs one fixed system tool and returns what it printed (the careful pass's battery and power probes).
 *
 * The argv is an array and no shell is involved. A failure, a timeout or a missing tool resolves to an empty string: the
 * callers treat "no answer" as "unknown", never as an error.
 */
import { execFile } from 'node:child_process'

export function readToolOutput(file: string, args: readonly string[], timeoutMs = 5_000): Promise<string> {
  return new Promise((resolve) => {
    try {
      execFile(file, [...args], { timeout: timeoutMs, windowsHide: true, shell: false }, (error, stdout) =>
        resolve(error ? '' : String(stdout))
      )
    } catch {
      resolve('')
    }
  })
}
