// Throwaway: each rule is taken out once, and a test has to notice.
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const M = 'src/main/features/custom-mcp/'
const B = 'src/main/brain/'
const D = B + 'context-dispatch.ts'
const wait = B + 'context-dispatch.cli-wait.test.ts'
const link = B + 'foundation/company-link.ts'
const linkTest = B + 'foundation/company-link.test.ts'
const boot = M + 'custom-mcp-bootstrap.ts'
const bootTest = M + 'custom-mcp-bootstrap.test.ts'
const source = M + 'research-source.ts'
const sourceTest = M + 'research-source.test.ts'
const forms = [
  ['nothing', D, 'let sent = false', 'let sent = false', wait],
  ['what had arrived is lost when the wait ends', D, 'if (lookup.attach) lookup.attach()', 'if (lookup.attach) localOnly(true)', wait],
  ['what a tool reports early is not kept', D, 'run.found = { blocks: [...run.found.blocks, ...blocks], sources: [...run.found.sources, ...sources] }', 'void [blocks, sources]', wait],
  ['stopping the slow tools empties what the others found', D, 'if (!ac.signal.aborted) run.found = all', 'run.found = all', wait],
  ['a find counts twice', D, 'if (!ac.signal.aborted) run.found = all', 'run.found = { blocks: [...run.found.blocks, ...all.blocks], sources: [...run.found.sources, ...all.sources] }', wait],
  ['a failure empties what had arrived', D, '/* what had arrived stays */', 'run.found = { blocks: [], sources: [] }', wait],
  ['the slow tools go on when the wait ends', D, '      researchAbort?.abort()\n', '', wait],
  ['after the stop a later attempt counts as cancelled', D, '      researchAbort?.abort()\n      researchAbort = undefined\n', '      researchAbort?.abort()\n', wait],
  ['a later attempt asks everybody again', D, '      researchAbort?.abort()\n', '      researchAbort?.abort()\n      remoteRun = undefined\n      sent = false\n', wait],
  ['a later attempt asks when the first one asked nobody', D, 'const mayWait = !sent && !lookup?.noTime', 'const mayWait = !lookup?.noTime', wait],
  ['each attempt asks again', D, 'if (mayWait && !remoteRun) {', 'if (!lookup?.noTime) {', wait],
  ['somebody is asked although no time is left', D, 'noTime: waitMs !== undefined && waitMs <= 0', 'noTime: false', wait],
  ['the time of the brain read is not counted', D, 'sent || readStartedAt === undefined ? 0 : Date.now() - readStartedAt', '0', wait],
  ['the time a failed AI took counts as waiting', D, 'sent || readStartedAt === undefined ? 0', 'readStartedAt === undefined ? 0', wait],
  ['notes left out once count as left out for good', D, '      cutOff = false\n', '', wait],
  ['another person gets what the tools found for the one before', D, ' && ownerStillCurrent(run.owner)', '', B + 'context-dispatch.research.test.ts'],
  ['a ticked tool does not report its find', source, 'if (block) onFound?.({ blocks: [block], sources: [source(c, block)] })', '', sourceTest],
  ['the ticked tools cannot report', boot, 'baseResearch.gather(prompt, signal, onFound)', 'baseResearch.gather(prompt, signal)', bootTest],
  ['the knowledge server does not report its find', boot, 'onFound?.(gathered)', '', bootTest],
  ['the knowledge server has less time than a ticked tool', link, 'deps.askWaitMs ?? RESEARCH_TIMEOUT_MS', 'deps.askWaitMs ?? 800', linkTest],
  ['ticks are trimmed at each save', M + 'registry.ts', "all[index].state !== 'enabled' && ", '', M + 'registry.test.ts'],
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
