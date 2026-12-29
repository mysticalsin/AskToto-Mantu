// Throwaway: each rule is taken out once, and its test has to notice.
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const S = 'src/main/win-security.ts'
const T = 'src/main/win-security-async.test.ts'
const forms = [
  ['the exit code does not matter', S, 'resolve(code === 0 ? parseProbeOutput(output) : null)', 'resolve(parseProbeOutput(output) ?? void code ?? null)', T],
  ['the time limit waits for the end', S, "child.on('error', () => resolve(null))", "child.on('error', () => undefined)", T],
  ['an open output is waited for', S, "child.on('exit', () => setTimeout(() => resolve(null), timeout).unref())", '', T],
  ['the output comes before the error', S, "      let output = ''\n", "      let output = ''\n      child.stdout!.setEncoding('utf8')\n", T]
]
let missed = 0
for (const [name, file, from, to, test] of [['nothing', S, "let output = ''", "let output = ''", T], ...forms]) {
  const text = readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
  if (text.split(from).length !== 2) {
    console.log(`WRONG FORM ${name}: the line was not found once`)
    missed++
    continue
  }
  writeFileSync(file, text.replace(from, () => to))
  const run = spawnSync('npx', ['vitest', 'run', test], { encoding: 'utf8' })
  writeFileSync(file, text)
  const out = `${run.stdout}${run.stderr}`.replace(/\x1b\[[0-9;]*m/g, '')
  const failed = [...out.matchAll(/^\s*(?:FAIL|×)\s+(.*)$/gm)].map((m) => m[1].trim())
  if ((run.status === 0) !== (name === 'nothing')) missed++
  console.log(`WRONG FORM ${name}: ${run.status === 0 ? 'all green' : 'noticed'} | ${(out.match(/Tests .*/) ?? [''])[0]} | ${[...new Set(failed)].slice(0, 3).join(' ;; ')}`)
}
console.log(`WRONG FORMS not as expected: ${missed} of ${forms.length + 1}`)
process.exit(missed ? 1 : 0)
