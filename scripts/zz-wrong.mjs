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
  ['nothing', D, 'const ATTACH_MS = 50', 'const ATTACH_MS = 50', wait],
  ['the recall may take as long as it likes', D, 'raceContextWait(recall(query), waitMs)', 'raceContextWait(recall(query), undefined)', wait],
  ['the tools do not hear how long the answer waits', D, 'deps.research!.gather(question!, ac.signal, waitMs)', 'deps.research!.gather(question!, ac.signal)', wait],
  ['no moment is kept to attach what was found', D, 'lookup.until - Date.now() - ATTACH_MS)', 'lookup.until - Date.now())', wait],
  ['the time of the brain read is not counted', D, 'until: Date.now() + waitMs', 'until: Date.now() + (maxWaitMs ?? 0)', wait],
  ['an attempt that was cut short is reused by one that may wait longer', D, 'if (cut && researchRun === run) researchRun = undefined', '', wait],
  ['the late end of a first attempt forgets the question of the second', D, 'if (cut && researchRun === run)', 'if (cut)', wait],
  ['every attempt asks the tools again', D, 'if (cut && researchRun === run) researchRun = undefined', 'researchRun = undefined', B + 'context-dispatch.research.test.ts'],
  ['a tool does not hear how long the answer waits', source, 'const limitMs = Math.min(timeoutMs, waitMs)', 'const limitMs = timeoutMs', sourceTest],
  ['a longer wait lengthens the time of a tool', source, 'const limitMs = Math.min(timeoutMs, waitMs)', 'const limitMs = waitMs', sourceTest],
  ['a tool is asked although no time is left', source, 'signal?.aborted || limitMs <= 0) return EMPTY()', 'signal?.aborted) return EMPTY()', sourceTest],
  ['the wait does not reach the ticked tools', boot, 'baseResearch.gather(prompt, signal, waitMs)', 'baseResearch.gather(prompt, signal)', bootTest],
  ['the wait does not reach the knowledge server', boot, 'companyBrain.askBlock(prompt, { signal, waitMs })', 'companyBrain.askBlock(prompt, { signal })', bootTest],
  ['the knowledge server does not hear how long the answer waits', link, 'Math.min(askWaitMs, opts?.waitMs ?? askWaitMs)', 'askWaitMs', linkTest],
  ['a longer wait lengthens the time of the knowledge server', link, 'Math.min(askWaitMs, opts?.waitMs ?? askWaitMs)', 'opts?.waitMs ?? askWaitMs', linkTest],
  ['the knowledge server is asked although no time is left', link, '!deps.enabled() || timeoutMs <= 0', '!deps.enabled()', linkTest],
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
