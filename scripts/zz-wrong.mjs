// Throwaway: each rule is taken out once, and a test has to notice.
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const M = 'src/main/features/custom-mcp/'
const R = 'src/renderer/src/features/settings/'
const S = M + 'custom-mcp-service.ts'
const page = R + 'CustomMcpSection.tsx'
const pageTest = R + 'CustomMcpSection.approved.test.tsx'
const forms = [
  ['nothing', M + 'policy.ts', 'companyDecides: false,', 'companyDecides: false,', M],
  ['the use of a server is left out of the rules a person reviewed', M + 'policy.ts', 'const { label: _label, ...rest } = server', 'const { label: _label, catalog: _use, ...rest } = server', M + 'policy.test.ts'],
  ['a check does not take the use of a server from the rules', S, 'catalogId: entryOf(r, policy)?.catalog,', '', M + 'custom-mcp-service.test.ts'],
  ['a server that is on again keeps all its ticks', M + 'registry.ts', 'next.researchTools.slice(0, free)', 'next.researchTools', M + 'registry.test.ts'],
  ['a server that is on again loses one tick too many', M + 'registry.ts', 'next.researchTools.slice(0, free)', 'next.researchTools.slice(0, Math.max(0, free - 1))', M + 'registry.test.ts'],
  ['a server that failed loses its ticks at once', M + 'registry.ts', "if (next.state === 'enabled' && next.researchTools)", 'if (next.researchTools)', M + 'registry.test.ts'],
  ['a server counts its own ticks against itself', M + 'registry.ts', "r.id !== id && r.state === 'enabled'", "r.state === 'enabled'", M + 'registry.test.ts'],
  ['ticks of servers that are off count', M + 'registry.ts', "r.id !== id && r.state === 'enabled'", 'r.id !== id', M + 'registry.test.ts'],
  ['the row speaks of questions although the company allows no such tool', M + 'service-helpers.ts', 'researchable(t) && listed(t.name)', 'researchable(t)', M + 'custom-mcp-service.test.ts'],
  ['a program without a list of tools may use all', M + 'service-helpers.ts', "(reg.transport.kind === 'https' || entry.tools !== null) && ", '', M],
  ['a failed first check does not name its row', S, '{ ...first, serverId: id }', 'first', M + 'custom-mcp-service.test.ts'],
  ['the reason of a failed first check stays with the tile', page, 'at: (r && !r.ok && r.serverId) || at', 'at', pageTest],
  ['the page does not go to the new row', page, 'ref={row.id === connected ? intoView : undefined}', 'ref={undefined}', pageTest],
  ['the page goes to every row', page, 'ref={row.id === connected ? intoView : undefined}', 'ref={intoView}', pageTest],
  ['the page goes to the new row only when all went well', page, 'r?.ok ? r.server.id : r?.serverId', 'r?.ok ? r.server.id : undefined', pageTest],
  ['the page goes to the new row only when it failed', page, 'r?.ok ? r.server.id : r?.serverId', 'r?.ok ? undefined : r?.serverId', pageTest],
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
