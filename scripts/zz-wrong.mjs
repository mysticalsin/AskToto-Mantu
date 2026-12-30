// Throwaway: each rule is taken out once, and a test has to notice.
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const M = 'src/main/features/custom-mcp/'
const R = 'src/renderer/src/features/settings/'
const forms = [
  ['nothing', M + 'policy.ts', 'companyDecides: false,', 'companyDecides: false,', M],
  ['only the first entry of a program counts', M + 'stdio-launch.ts', 'entries.find((s) => s.args?.length === given.length', 'entries.slice(0, 1).find((s) => s.args?.length === given.length', M + 'stdio-launch.test.ts'],
  ['an open entry goes before the exact one', M + 'stdio-launch.ts', 'entries.find((s) => s.args?.length === given.length', '(interpreter ? undefined : entries.find((s) => !s.args)) ?? entries.find((s) => s.args?.length === given.length', M + 'stdio-launch.test.ts'],
  ['a shell with open arguments is taken', M + 'stdio-launch.ts', '(interpreter ? undefined : entries.find((s) => !s.args))', 'entries.find((s) => !s.args)', M + 'stdio-launch.test.ts'],
  ['further arguments are taken', M + 'stdio-launch.ts', 's.args?.length === given.length && s.args.every(', 's.args?.every(', M + 'stdio-launch.test.ts'],
  ['fewer arguments are taken', M + 'stdio-launch.ts', 's.args?.length === given.length && s.args.every((a, i) => a === given[i])', 's.args !== undefined && given.every((a, i) => a === s.args?.[i])', M + 'stdio-launch.test.ts'],
  ['the reason at Connect stands below the list', R + 'CustomMcpSection.tsx', 'customMcp.draftFromCatalog(call), entry.key)', 'customMcp.draftFromCatalog(call))', R + 'CustomMcpSection.approved.test.tsx'],
  ['the reason at a row stands below the list', R + 'CustomMcpSection.tsx', 'customMcp.refresh(row.id), row.id)', 'customMcp.refresh(row.id))', R + 'CustomMcpSection.approved.test.tsx'],
  ['the reason stands twice in a row', R + 'CustomMcpSection.tsx', 'row.lastError && place !== row.id && (', 'row.lastError && (', R + 'CustomMcpSection.approved.test.tsx'],
  ['the reason leaves with its server', R + 'CustomMcpSection.tsx', 'message && at === place ?', 'message && at === message.at ?', R + 'CustomMcpSection.approved.test.tsx'],
]
if (process.argv.includes('--count')) {
  for (const [name, file, from] of forms) {
    const found = readFileSync(file, 'utf8').split(from).length - 1
    if (found !== 1) console.log(`${found} times: ${name} in ${file}`)
  }
  console.log(`${forms.length} forms looked up`)
  process.exit(0)
}
let missed = 0
for (const [name, file, from, to, test] of forms) {
  const kept = readFileSync(file, 'utf8')
  const text = kept.replace(/\r\n/g, '\n')
  if (text.split(from).length !== 2) {
    console.log(`WRONG FORM ${name}: the line was not found once`)
    missed++
    continue
  }
  writeFileSync(file, text.replace(from, () => to))
  const tests = name === 'nothing' ? [...new Set(forms.map((form) => form[4]))] : [test]
  const run = spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', ...tests], { encoding: 'utf8' })
  writeFileSync(file, kept)
  const out = `${run.stdout}${run.stderr}`.replace(/\x1b\[[0-9;]*m/g, '')
  const failed = [...out.matchAll(/^\s*FAIL\s+(.*)$/gm)].map((m) => m[1].trim().split(' > ').slice(1).join(' > '))
  if ((run.status === 0) !== (name === 'nothing')) missed++
  console.log(`WRONG FORM ${name}: ${run.status === 0 ? 'all green' : 'noticed'} | ${(out.match(/Tests .*/) ?? [''])[0]} | ${[...new Set(failed)].slice(0, 3).join(' ;; ')}`)
}
console.log(`WRONG FORMS not as expected: ${missed} of ${forms.length}`)
process.exit(missed ? 1 : 0)
