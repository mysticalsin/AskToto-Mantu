// Throwaway: each repair is taken out once, and its test has to notice.
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const S = 'src/main/win-security.ts'
const forms = [
  ['the exchange check is missing', S, 'if (!aclMemo && now && sameTrustedAdminSnapshot(st, now))', 'if (!aclMemo && now)', 'src/main/win-security-async.test.ts'],
  ['the folder comes from the variable', S, 'const PROGRAM_DATA = programDataPath()', 'const PROGRAM_DATA = process.env.ProgramData || programDataPath()', 'src/main/win-security.test.ts'],
  ['PowerShell gets an input to wait for', S, "stdio: ['ignore', 'pipe', 'ignore'], signal", "stdio: ['pipe', 'pipe', 'ignore'], signal", 'src/main/win-security-async.test.ts'],
  ['no time limit for the question', S, 'const signal = AbortSignal.timeout(timeout)', 'const signal = undefined', 'src/main/win-security-async.test.ts'],
  ['nobody asks early', 'src/main/launch-guard.ts', 'machinePolicyAsked = askAboutMachinePolicyEarly()', 'machinePolicyAsked = Promise.resolve(void askAboutMachinePolicyEarly)', 'src/main/launch-guard.test.ts'],
  ['the start does not wait for the answer', 'src/main/index.ts', 'await Promise.all([machinePolicyAsked, migrateSettingsFileOnBoot()])', 'await migrateSettingsFileOnBoot()', 'src/main/lifecycle/boot-work.test.ts'],
  ["the person's TEMP reaches the tool", 'src/main/windows-system-root.ts', '    TEMP: temp,\n', '', 'src/main/windows-system-root.launch.test.ts'],
  ['the layout is read without a window', 'src/main/infra/observability/reveal-trace.ts', 'if (window) layout = opts.layout()', 'layout = opts.layout()', 'src/main/infra/observability/reveal-trace.test.ts'],
  ['the raw keystore variable decides', 'src/main/auth-keychain.ts', '|| localKeystoreEnabled()', "|| process.env.ASKTOTO_LOCAL_KEYSTORE === '1'", 'src/main/auth-config.keychain.test.ts']
]
let missed = 0
for (const [name, file, from, to, test] of forms) {
  const text = readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
  if (text.split(from).length !== 2) {
    console.log(`WRONG FORM ${name}: the line was not found once`)
    missed++
    continue
  }
  writeFileSync(file, text.replace(from, () => to))
  const run = spawnSync('npx', ['vitest', 'run', test], { encoding: 'utf8', shell: process.platform === 'win32' })
  writeFileSync(file, text)
  const out = `${run.stdout}${run.stderr}`.replace(/\x1b\[[0-9;]*m/g, '')
  const failed = [...out.matchAll(/^\s*(?:FAIL|×)\s+(.*)$/gm)].map((m) => m[1].trim())
  if (run.status === 0) missed++
  console.log(`WRONG FORM ${name}: ${run.status === 0 ? 'NOT NOTICED' : 'noticed'} | ${(out.match(/Tests .*/) ?? [''])[0]} | ${[...new Set(failed)].slice(0, 3).join(' ;; ')}`)
}
console.log(`WRONG FORMS not noticed: ${missed} of ${forms.length}`)
process.exit(missed ? 1 : 0)
