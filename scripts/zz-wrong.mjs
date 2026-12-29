// Throwaway: each rule is taken out once, and a test has to notice.
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const M = 'src/main/features/custom-mcp/'
const R = 'src/renderer/src/features/settings/'
const forms = [
  ['nothing', M + 'policy.ts', 'companyDecides: false,', 'companyDecides: false,', M],
  ['the block of the company decides nothing', M + 'policy.ts', '    servers,\n    companyDecides: true,\n', '    servers,\n    companyDecides: false,\n', M + 'policy.test.ts'],
  ['the block of the per-user file decides nothing', M + 'policy.ts', '  policy = { ...policy, companyDecides: true }\n', '', M + 'policy.test.ts'],
  ['a file that cannot be used decides nothing', M + 'policy.ts', '  allow: false,\n  companyDecides: true,\n', '  allow: false,\n', M + 'policy.test.ts'],
  ['the per-user file is not read again', M + 'custom-mcp-bootstrap.ts', '    await refreshPolicy()\n    let rule', '    let rule', M + 'custom-mcp-bootstrap.test.ts'],
  ['an unreadable policy opens', M + 'custom-mcp-bootstrap.ts', "let rule: string | null = 'customMcp.invalid'", 'let rule: string | null = null', M + 'custom-mcp-bootstrap.test.ts'],
  ['what runs goes on', M + 'custom-mcp-bootstrap.ts', '    if (rule) deps.stopOwnServers()\n', '', M + 'custom-mcp-bootstrap.test.ts'],
  ['an added server keeps its tile', M + 'catalog.ts', 'registered.some((row) => isRowOf(server, row)) ? { ...entry, added: true } : entry', 'entry', M + 'catalog.test.ts'],
  ['the page does not hear the rule', 'src/main/ipc/custom-mcp-ipc.ts', '...(ownServersRule ? { ownServersRule } : {})', '...{}', 'src/main/ipc/custom-mcp-ipc.test.ts'],
  ['Connect does not ask', 'src/main/ipc/brain-connectors.ts', '    const refused = await refusedByCompany(deps)\n    if (refused) return refused\n', '', 'src/main/ipc/brain-connectors.test.ts'],
  ['the coach still lists them', 'src/main/features/live-coach/coach-sources.ts', 'async list(): Promise<CoachSourceStatus[]> {\n      const s = await settingsNow()', 'async list(): Promise<CoachSourceStatus[]> {\n      const s = deps.settings()', 'src/main/features/live-coach/coach-sources.test.ts'],
  ['the coach still asks them', 'src/main/features/live-coach/coach-sources.ts', 'Promise<CoachSourceTip[]> {\n      const s = await settingsNow()', 'Promise<CoachSourceTip[]> {\n      const s = deps.settings()', 'src/main/features/live-coach/coach-sources.test.ts'],
  ['the coach is not told', 'src/main/lifecycle/live-coach-wiring.ts', '            ownServersRule: deps.customMcp.ownServersRule,\n', '', 'src/main/lifecycle/live-coach-sources-wiring.test.ts'],
  ['the form stays', R + 'BrainConnectionsSection.tsx', '{rule ? null : (', '{rule === "" ? null : (', R + 'BrainConnectionsSection.reconnect.test.tsx'],
  ['a saved program keeps Connect', R + 'BrainConnectionsSection.tsx', '{!row.connected && !rule && (row.commandArgv', '{!row.connected && (row.commandArgv', R + 'BrainConnectionsSection.reconnect.test.tsx'],
  ['no tiles', R + 'CustomMcpSection.tsx', '{approved.map((entry) => (', '{approved.slice(9).map((entry) => (', R + 'CustomMcpSection.approved.test.tsx'],
  ['added servers have tiles', R + 'CustomMcpSection.tsx', 'r.entries.filter((entry) => !entry.added)', 'r.entries', R + 'CustomMcpSection.approved.test.tsx'],
  ['a token stays on the page', R + 'CustomMcpSection.tsx', '    setTokens({}) // a typed token leaves the page with the call\n', '', R + 'CustomMcpSection.approved.test.tsx'],
  ['a token goes along anyway', R + 'custom-mcp-view-model.ts', "  if (entry.auth !== 'choose') return { key: entry.key }\n", '', R + 'custom-mcp-view-model.test.ts'],
  ['typed questions with the screen stay home', 'src/main/brain/research-query.ts', "if (req.wantsScreenContext && typedScreenUse(prompt) === 'asks') return undefined", 'if (req.wantsScreenContext) return undefined', 'src/main/brain/research-query.test.ts'],
  ['questions about the screen go out', 'src/main/brain/research-query.ts', "if (req.wantsScreenContext && typedScreenUse(prompt) === 'asks') return undefined", '', 'src/main/brain/research-query.test.ts'],
  ['every row with the id is taken', M + 'catalog.ts', 'row.catalogId === catalogId && isRowOf(server, row)', 'row.catalogId === catalogId', M + 'catalog.test.ts'],
  ['any listed scope decides the sign-in', M + 'catalog.ts', "decidedAuth(server) ? 'entra' : 'choose'", "server.scopes?.length === 1 ? 'entra' : 'choose'", M + 'catalog.test.ts'],
  ['no listed scope decides the sign-in', M + 'catalog.ts', "decidedAuth(server) ? 'entra' : 'choose'", "'choose'", M + 'catalog.test.ts'],
  ['the catalog id is not passed on', M + 'catalog.ts', 'deps.draft(payload, catalogId)', 'deps.draft(payload)', M + 'catalog.test.ts'],
  ['the catalog id is not saved', M + 'custom-mcp-service.ts', '...(catalogId ? { catalogId } : {})', '...{}', M + 'custom-mcp-bootstrap.test.ts'],
  ['a program without listed tools gives a riddle', M + 'custom-mcp-service.ts', "input.allowedTools ? fail('invalid_input') : fail('policy_blocked', 'customMcp.toolNotListed')", "fail('invalid_input')", M + 'stdio-tool-list.test.ts'],
  ['the rule is asked only before Connect', 'src/main/ipc/brain-connectors.ts', '    const refusedMeanwhile = await refusedByCompany(deps)\n    if (refusedMeanwhile) return refusedMeanwhile\n', '', 'src/main/ipc/brain-connectors.test.ts'],
  ['the app gives Connect no rule', 'src/main/index.ts', 'ownServersRule: owners.ownServersRule', 'ownServersRule: async () => null', 'src/main/ipc/brain-connectors.test.ts'],
  ['nothing stops the running program', 'src/main/lifecycle/owner-session-wiring.ts', 'stopOwnServers: onLocalProgramExit', 'stopOwnServers: () => undefined', 'src/main/lifecycle/owner-session-wiring.test.ts'],
  ['Test takes an own server', 'src/shared/mcp-connections.ts', "McpConnectionIdSchema.refine((id) => !CUSTOM_MCP_CONNECTION_ID.test(id), 'Unknown MCP connection id.'),", 'McpConnectionIdSchema,', 'src/shared/ipc.test.ts'],
  ['Remove keeps the row', 'src/shared/mcp-connections.ts', '|| !done.remove)', '|| true)', 'src/shared/mcp-connections.test.ts'],
  ['Remove takes a named connection', 'src/shared/mcp-connections.ts', "row.kind !== 'custom' || ", '', 'src/shared/mcp-connections.test.ts'],
  ['the page never asks to remove', R + 'BrainConnectionsSection.tsx', 'remove: !row.connected }', 'remove: false }', R + 'BrainConnectionsSection.reconnect.test.tsx']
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
  const run = spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', test], { encoding: 'utf8' })
  writeFileSync(file, kept)
  const out = `${run.stdout}${run.stderr}`.replace(/\x1b\[[0-9;]*m/g, '')
  const failed = [...out.matchAll(/^\s*FAIL\s+(.*)$/gm)].map((m) => m[1].trim().split(' > ').slice(1).join(' > '))
  if ((run.status === 0) !== (name === 'nothing')) missed++
  console.log(`WRONG FORM ${name}: ${run.status === 0 ? 'all green' : 'noticed'} | ${(out.match(/Tests .*/) ?? [''])[0]} | ${[...new Set(failed)].slice(0, 3).join(' ;; ')}`)
}
console.log(`WRONG FORMS not as expected: ${missed} of ${forms.length}`)
process.exit(missed ? 1 : 0)
