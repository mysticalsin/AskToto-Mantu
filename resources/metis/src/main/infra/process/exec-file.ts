/**
 * exec-file.ts — a one-shot child process for a fixed system tool (M2-0429: /usr/bin/tccutil for Repair).
 *
 * The argv is an array and `shell` is pinned to false, so no argument is ever parsed by a shell. The callback
 * receives child_process.execFile's error unchanged: `code` is the exit status, or a string errno when the
 * spawn itself failed.
 */
import { execFile, execFileSync } from 'node:child_process'

export type ExecFileError = Error & { code?: number | string | null }

export function execFileNoShell(
  file: string,
  args: readonly string[],
  options: { shell: false; timeout: number; windowsHide: true },
  callback: (error: ExecFileError | null) => void
): void {
  execFile(file, [...args], options, (error) => callback(error))
}

/**
 * Same fixed-argv, no-shell one-shot as above, but hands back what the tool printed (status commands of the AI
 * CLIs).
 */
export function execFileNoShellOutput(
  file: string,
  args: readonly string[],
  options: { shell: false; timeout: number; windowsHide: true; env?: NodeJS.ProcessEnv },
  callback: (error: ExecFileError | null, stdout: string, stderr: string) => void
): void {
  execFile(file, [...args], options, (error, stdout, stderr) => callback(error, String(stdout), String(stderr)))
}

/**
 * Synchronous fixed-argv read. A non-zero exit, a timeout, or a spawn error becomes `{ ok: false, stdout: '' }`.
 * The caught error is dropped so a password on stdout or stderr cannot ride out in the exception text.
 */
export function execFileSyncNoShellOutput(
  file: string,
  args: readonly string[],
  options: { shell: false; timeout: number; windowsHide: true }
): { ok: boolean; stdout: string } {
  try {
    const stdout = execFileSync(file, [...args], {
      timeout: options.timeout,
      encoding: 'utf8',
      shell: false,
      windowsHide: true,
      // execFileSync inherits stderr unless stdio is set, which would print a password or a path.
      stdio: ['ignore', 'pipe', 'pipe']
    })
    return { ok: true, stdout }
  } catch {
    return { ok: false, stdout: '' }
  }
}
