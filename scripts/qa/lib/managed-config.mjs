// A packaged build with no sign-in configuration walls every privileged call, so nothing can be seeded. The documented
// opt-out is a machine-wide managed-config that only an administrator can write; it also lets the run attach over
// --remote-debugging-port, which an installed app otherwise refuses. A hosted runner writes one for the
// length of the measurement, locked down the way src/main/win-security.ts requires, by SID so no locale matters.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, win32 } from 'node:path'
import { isHostedRunner } from './windows-host.mjs'

function icacls(args) {
  const system32 = win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32')
  execFileSync(win32.join(system32, 'icacls.exe'), args, { stdio: 'ignore', timeout: 30_000 })
}

/** Returns the function that removes what was written. Never touches a config that was already there. */
export function allowNoSsoOnRunner(env = process.env, run = icacls) {
  if (!isHostedRunner(env)) throw new Error('a machine config is only ever written on a hosted CI runner')
  const directory = join(env.ProgramData || env.PROGRAMDATA || 'C:\\ProgramData', 'Métis')
  const file = join(directory, 'managed-config.json')
  if (existsSync(file)) throw new Error(`${file} already exists and is left alone`)
  const madeDirectory = !existsSync(directory)
  mkdirSync(directory, { recursive: true })
  const remove = () => {
    rmSync(file, { force: true })
    if (!madeDirectory) return
    try {
      rmdirSync(directory)
    } catch {
      // The app put something else there.
    }
  }
  try {
    writeFileSync(file, '{"allowNoSso":true,"allowDebugSwitches":true}\n', { flag: 'wx' })
    run([file, '/inheritance:r', '/grant:r', '*S-1-5-18:(F)', '*S-1-5-32-544:(F)', '*S-1-5-32-545:(R)'])
    run([file, '/setowner', '*S-1-5-32-544'])
  } catch (error) {
    remove()
    throw error
  }
  return remove
}
