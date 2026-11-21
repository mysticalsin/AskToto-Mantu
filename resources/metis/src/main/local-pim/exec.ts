import { execFile } from 'node:child_process'
import type { LocalPimCommand, LocalPimExec, LocalPimExecResult } from './read'

const MAX_STDOUT = 256 * 1024
const MAX_STDERR = 500

/**
 * The only process start for a local agenda read. execFile, argv array, shell false.
 * Stderr is kept only so the caller can recognise an Automation refusal code. It is not logged.
 */
export const runLocalPimProcess: LocalPimExec = (command: LocalPimCommand) =>
  new Promise((resolve) => {
    const failed: LocalPimExecResult = { ok: false, stdout: '', stderr: '', timedOut: false }
    try {
      execFile(
        command.file,
        [...command.args],
        {
          shell: false,
          timeout: command.timeoutMs,
          windowsHide: true,
          maxBuffer: MAX_STDOUT,
          encoding: 'utf8'
        },
        (error, stdout, stderr) => {
          resolve({
            ok: error == null,
            stdout: typeof stdout === 'string' ? stdout.slice(0, MAX_STDOUT) : '',
            stderr: typeof stderr === 'string' ? stderr.slice(0, MAX_STDERR) : '',
            timedOut: Boolean(error && (error as { killed?: boolean }).killed)
          })
        }
      )
    } catch {
      resolve(failed)
    }
  })
