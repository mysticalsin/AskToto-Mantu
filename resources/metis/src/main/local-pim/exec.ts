import { spawn } from 'node:child_process'

/** Red stub. The real runner uses execFile and shell: false. */
export const runLocalPimProcess = (command: { file: string; args: readonly string[] }): void => {
  spawn(command.file, [...command.args], { shell: true })
}
