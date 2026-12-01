/**
 * tool-output.ts: runs one fixed system tool and returns what it printed (the careful pass's battery and power probes).
 *
 * The argv is an array and no shell is involved. Timeout stays the third argument. `env`, when set, replaces the
 * inherited environment. A failure, a timeout or a missing tool resolves to an empty string: callers treat "no
 * answer" as "unknown", never as an error.
 */
import { execFile, type ExecFileOptions } from 'node:child_process'

export function readToolOutput(
  file: string,
  args: readonly string[],
  timeoutMs = 5_000,
  options?: { readonly env?: NodeJS.ProcessEnv }
): Promise<string> {
  const execOptions: ExecFileOptions = { timeout: timeoutMs, windowsHide: true, shell: false }
  if (options?.env !== undefined) execOptions.env = options.env
  return new Promise((resolve) => {
    try {
      execFile(file, [...args], execOptions, (error, stdout) => resolve(error ? '' : String(stdout)))
    } catch {
      resolve('')
    }
  })
}
