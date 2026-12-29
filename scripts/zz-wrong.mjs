// Throwaway: each rule is taken out once, and a test has to notice.
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const S = 'src/main/win-security.ts'
const looks = 'src/main/win-security.machine-policy.test.ts'
const all = 'src/main/win-security.test.ts'
const win = process.platform === 'win32'
const forms = [
  ['the start does not compare', ' || sha256(bytes) !== trusted) return REFUSED_POLICY', ') return REFUSED_POLICY', looks],
  ['the running app does not compare', "(typeof trusted === 'string' && sha256(bytes) !== trusted) ||", '', looks],
  ['the exact bytes are not compared', ' ||\n      (trusted !== null && sha256(bytes) !== trusted)', '', looks],
  ['any text counts as a hash', '/^[0-9a-f]{64}$/.test(record.sha256)', 'true', all],
  ...(win
    ? [
        ['it asks for names', '$sid = [Security.Principal.SecurityIdentifier]', '$sid = [Security.Principal.NTAccount]', all],
        ['it hashes something else', '.ComputeHash($file)', '.ComputeHash([byte[]](1,2,3))', all]
      ]
    : [])
]
let missed = 0
for (const [name, from, to, test] of [
  ['nothing', "let warnedUntrusted = false\n", "let warnedUntrusted = false\n", looks],
  ['nothing', "let warnedUntrusted = false\n", "let warnedUntrusted = false\n", all],
  ...forms
]) {
  const text = readFileSync(S, 'utf8').replace(/\r\n/g, '\n')
  if (text.split(from).length !== 2) {
    console.log(`WRONG FORM ${name}: the line was not found once`)
    missed++
    continue
  }
  writeFileSync(S, text.replace(from, () => to))
  const run = spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', test], { encoding: 'utf8' })
  writeFileSync(S, text)
  const out = `${run.stdout}${run.stderr}`.replace(/\x1b\[[0-9;]*m/g, '')
  const failed = [...out.matchAll(/^\s*FAIL\s+(.*)$/gm)].map((m) => m[1].trim().split(' > ').slice(1).join(' > '))
  if ((run.status === 0) !== (name === 'nothing')) missed++
  console.log(`WRONG FORM ${name}: ${run.status === 0 ? 'all green' : 'noticed'} | ${(out.match(/Tests .*/) ?? [''])[0]} | ${[...new Set(failed)].slice(0, 3).join(' ;; ')}`)
}
console.log(`WRONG FORMS not as expected: ${missed} of ${forms.length + 2}`)
process.exit(missed ? 1 : 0)
