// Throwaway: each rule is taken out once, and a test has to notice.
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const M = 'src/main/features/custom-mcp/'
const R = 'src/renderer/src/features/settings/'
const forms = [
  ['nothing', M + 'policy.ts', 'companyDecides: false,', 'companyDecides: false,', M],
  ['History sends its words again', 'src/main/ipc/history-ipc.ts', "    return searchMeetingsLatest(String(q ?? '')).catch(unread)\n", "    return import('../brain/foundation/company-link').then(async (m) => {\n      await m.installedCompanyBrainLink()?.askBlock(String(q ?? ''))\n      return searchMeetingsLatest(String(q ?? '')).catch(unread)\n    })\n", 'src/main/ipc/history-ipc.test.ts'],
  ['the card is silent', M + 'custom-mcp-service.ts', '...knowledgeLine(reg, chosen),', '', M + 'custom-mcp-service.test.ts'],
  ['the card of every server says it', M + 'service-helpers.ts', 'reg.catalogId === COMPANY_BRAIN_CATALOG_ID && chosen.some(researchable)', 'chosen.some(researchable)', M + 'custom-mcp-service.test.ts'],
  ['the card says it without a tool that takes a question', M + 'service-helpers.ts', 'reg.catalogId === COMPANY_BRAIN_CATALOG_ID && chosen.some(researchable)', 'reg.catalogId === COMPANY_BRAIN_CATALOG_ID', M + 'custom-mcp-service.test.ts'],
  ['its row offers a tick', R + 'custom-mcp-view-model.ts', 'const canUseForAsk = on && !knowledge && t.allowed', 'const canUseForAsk = on && t.allowed', R + 'custom-mcp-view-model.test.ts'],
  ['its row says nothing', R + 'custom-mcp-view-model.ts', 'askedWithoutTick: knowledge && ', 'askedWithoutTick: false && ', R + 'custom-mcp-view-model.test.ts'],
  ['every row says it', R + 'custom-mcp-view-model.ts', 'askedWithoutTick: knowledge && ', 'askedWithoutTick: ', R + 'custom-mcp-view-model.test.ts'],
  ['its row says it without a tool that takes a question', R + 'custom-mcp-view-model.ts', "v.tools.some((t) => t.effect === 'read' && t.researchable)", 'true', R + 'custom-mcp-view-model.test.ts'],
  ['a fourth tool is taken', M + 'registry.ts', "return { ok: false, error: 'too_many_tools' } as const", 'void 0', M + 'registry.test.ts'],
  ['the other servers do not count', M + 'registry.ts', 'others.length + unique.length > CUSTOM_MCP_MAX_ASK_TOOLS', 'unique.length > CUSTOM_MCP_MAX_ASK_TOOLS', M + 'registry.test.ts'],
  ['servers that are off count', M + 'registry.ts', "all.filter((r) => r.id !== id && r.state === 'enabled')", 'all.filter((r) => r.id !== id)', M + 'registry.test.ts'],
  ['one over the limit cannot be taken away', M + 'registry.ts', 'unique.length > (reg.researchTools ?? []).length &&', '', M + 'registry.test.ts'],
  ['the page hears another reason', 'src/main/ipc/custom-mcp-ipc.ts', "if (r.error === 'not_found' || r.error === 'too_many_tools') return", "if (r.error === 'not_found') return", 'src/main/ipc/custom-mcp-ipc.test.ts'],
  ['Ask takes a fourth', M + 'research-source.ts', 'CUSTOM_MCP_MAX_ASK_TOOLS)', '9)', M + 'research-source.test.ts'],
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
