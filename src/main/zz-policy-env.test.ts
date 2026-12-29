import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { it, vi } from 'vitest'
import { aclProbeCommand, parseAclOutput } from './win-security'

vi.mock('electron')

// Throwaway: what a person's variables do to the question about the file permissions, on a real Windows.
it('says what stops the question', () => {
  const file = join(mkdtempSync('C:\\ProgramData\\Metis__probe-'), 'managed-config.json')
  writeFileSync(file, '{}')
  const spec = aclProbeCommand(file)
  const small = { SystemRoot: 'C:\\Windows', windir: 'C:\\Windows', SystemDrive: 'C:', PATH: 'C:\\Windows\\System32;C:\\Windows' }
  const profiler = { COR_ENABLE_PROFILING: '1', COR_PROFILER: '{11111111-2222-3333-4444-555555555555}' }
  const ask = (name: string, env: NodeJS.ProcessEnv, script = spec.args): void => {
    const t = performance.now()
    let said = ''
    try {
      said = execFileSync(spec.command, script, { input: spec.input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 8000, windowsHide: true, env })
    } catch (e) {
      const x = e as { status?: number; signal?: string; stderr?: string; stdout?: string }
      said = `status ${x.status} ${x.signal ?? ''} ${String(x.stdout ?? '').slice(0, 120)} ${String(x.stderr ?? '').slice(0, 200)}`.replace(/\s+/g, ' ')
    }
    const answered = parseAclOutput(said) !== null
    console.log(`ROW ${name.padEnd(34)} ${answered ? 'answered' : 'NO ANSWER'} ${Math.round(performance.now() - t)} ms ${answered ? '' : said.slice(0, 300)}`)
  }
  for (let i = 0; i < 6; i++) {
    ask('all variables', process.env)
    ask('four variables', small)
  }
  const bad: Record<string, NodeJS.ProcessEnv> = {
    'COMPLUS_Version v0.0.0': { COMPLUS_Version: 'v0.0.0' },
    'COMPLUS_Version v2.0.50727': { COMPLUS_Version: 'v2.0.50727' },
    'COMPLUS_Version v1.1.4322': { COMPLUS_Version: 'v1.1.4322' },
    'COMPLUS_ApplicationMigrationRuntimeActivationConfigPath': { COMPLUS_ApplicationMigrationRuntimeActivationConfigPath: 'C:\\planted' },
    'COMPLUS_GCHeapHardLimit 1': { COMPLUS_GCHeapHardLimit: '1' },
    'COMPLUS_InstallRoot': { COMPLUS_InstallRoot: 'C:\\planted' },
    'COMPLUS_LoadFromLocalSystem': { COMPLUS_OnlyUseLatestCLR: '0', COMPLUS_BuildFlavor: 'zzz' },
    'profiler that does not exist': profiler,
    'profiler path that does not exist': { ...profiler, COR_PROFILER_PATH: 'C:\\planted\\none.dll' },
    'profiler path kernel32': { ...profiler, COR_PROFILER_PATH: 'C:\\Windows\\System32\\kernel32.dll' },
    'PSModulePath': { PSModulePath: 'C:\\planted' },
    'PSExecutionPolicyPreference': { PSExecutionPolicyPreference: 'Restricted' },
    'PATH planted': { PATH: 'C:\\planted', Path: 'C:\\planted' },
    'SystemRoot planted': { SystemRoot: 'C:\\planted', windir: 'C:\\planted' },
    'TEMP planted': { TEMP: 'Q:\\none', TMP: 'Q:\\none' },
    '__PSLockdownPolicy 4': { __PSLockdownPolicy: '4' }
  }
  for (const [name, env] of Object.entries(bad)) {
    ask(name, { ...process.env, ...env })
  }
  const list = Buffer.from('[Environment]::GetEnvironmentVariables().Keys | Sort-Object', 'utf16le').toString('base64')
  const names = execFileSync(spec.command, [...spec.args.slice(0, 3), list], { encoding: 'utf8', env: small, windowsHide: true })
  console.log('ROW variables the small set starts with: ' + names.split(/\s+/).join(' '))
}, 240_000)
