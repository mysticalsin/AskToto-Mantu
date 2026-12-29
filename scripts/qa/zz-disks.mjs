// Throwaway: node zz-disks.mjs "<name>=<folder>" … : the app's own History and confidential check on real disks, no times made up.
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
const root = process.cwd()
const require = createRequire(join(root, 'package.json'))
const { build } = require('esbuild')
const out = join(tmpdir(), `disks-${process.pid}.cjs`), entry = join(root, 'scripts', 'qa', 'zz-entry.ts')
writeFileSync(entry, `export { clearHistoryReadCache, listMeetings } from '../../src/main/history-read'
export { useStorageForTests } from '../../src/main/infra/storage/meetings-storage'
export { readConfidentialMeetingsMemo, resetConfidentialMemoForTests } from '../../src/main/brain/confidential-memo'\n`)
const own = { logger: 'const l={info(){},warn(){},error(){},debug(){}};module.exports={auditLog(){},mainLog:l}', store: 'module.exports={getSettings:()=>globalThis.__s,setSettings(){},onSettingsChanged(){return()=>{}}}',
  electron: 'module.exports={app:{getPath:()=>"/nonexistent",getVersion:()=>"0",isPackaged:false,on(){},once(){}},ipcMain:{handle(){},on(){}},BrowserWindow:class{static getAllWindows(){return []}},utilityProcess:{fork(){throw new Error("no")}},safeStorage:{isEncryptionAvailable:()=>false}}' }
const main = join(root, 'src', 'main') + sep
await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'error', alias: { '@shared': join(root, 'src', 'shared') },
  define: { __METIS_QA_IDENTITY__: 'false', __METIS_FEEDBACK_EMAIL__: '""' }, external: ['sherpa-onnx-node', '*.node'],
  plugins: [{ name: 's', setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'stub' }))
    b.onResolve({ filter: /^\.\.?\// }, (a) => { const p = resolve(dirname(a.importer), a.path).replace(/\.ts$/, ''); const n = p.startsWith(main) ? p.slice(main.length) : ''; if (n === 'logger' || n === 'store') return { path: n, namespace: 'stub' } })
    b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({ contents: own[a.path], loader: 'js' }))
  } }] })
const fsp = require('node:fs/promises')
let reads = 0
const readFile = fsp.readFile
fsp.readFile = async (p, ...r) => { if (String(p).endsWith('.md')) reads++; return readFile(p, ...r) }
const app = require(out)
let ahead = 0
const now = Date.now
Date.now = () => now() + ahead
const N = 40
const text = (i, flag) => `---\ntype: meeting-transcript\ntitle: Meeting ${i}\nconfidential: ${flag ? 'true ' : 'false'}\n---\n\nbudget review\n`
let bad = 0
for (const arg of process.argv.slice(2)) {
  const [name, folder] = [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)]
  mkdirSync(folder, { recursive: true })
  const file = (i) => `2024-01-01_09${String(i).padStart(4, '0')}-m${i}.md`
  // As versions before 2.12 saved a meeting.
  for (let i = 0; i < N; i++) { const f = join(folder, file(i)); await fsp.writeFile(`${f}.t`, text(i, false), { mode: 0o600 }); await fsp.rename(`${f}.t`, f) }
  // One from before 2009, as a person may have imported it.
  utimesSync(join(folder, file(N - 1)), new Date('2005-05-05T10:00:00Z'), new Date('2005-05-05T10:00:00Z'))
  const st = Array.from({ length: N }, (_, i) => statSync(join(folder, file(i))))
  const s = (globalThis.__s = { meetingsFolder: folder, encryptTranscripts: false })
  app.useStorageForTests(); app.clearHistoryReadCache(); app.resetConfidentialMemoForTests()
  const ask = async () => { reads = 0; const hidden = [...(await app.readConfidentialMeetingsMemo(s))]; return [reads, hidden] }
  await app.listMeetings()
  const [first] = await ask()
  ahead += 6 * 60_000
  const [later] = await ask()
  // The flag is set by another program: same size, and the modified time put back exactly.
  const victim = join(folder, file(3))
  if (process.platform === 'win32')
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '$p=$env:F; $t=[IO.File]::GetLastWriteTimeUtc($p); [IO.File]::WriteAllText($p,$env:B); [IO.File]::SetLastWriteTimeUtc($p,$t)'], { env: { ...process.env, F: victim, B: text(3, true) } })
  else execFileSync('/bin/sh', ['-c', 'touch -r "$F" "$F.ref" && printf %s "$B" > "$F" && touch -r "$F.ref" "$F" && rm "$F.ref"'], { env: { ...process.env, F: victim, B: text(3, true) } })
  const back = statSync(victim)
  const same = back.mtimeMs === st[3].mtimeMs && back.size === st[3].size
  const [, atOnce] = await ask()
  ahead += 6 * 60_000
  const [, after] = await ask()
  const kinds = new Set(st.map((x) => x.ctimeMs)).size
  const right = after.includes(file(3))
  if (!right) bad++
  console.log(`${right ? 'ok  ' : 'NOT '} ${name}: change time later ${st.filter((x) => x.ctimeMs > x.mtimeMs).length}, equal ${st.filter((x) => x.ctimeMs === x.mtimeMs).length}, earlier ${st.filter((x) => x.ctimeMs < x.mtimeMs).length} of ${N}, ${kinds} different ones | opened again after History ${first}, six minutes later ${later} | flagged with the same size and time (${same ? 'put back exactly' : 'NOT put back'}): hidden at once ${atOnce.includes(file(3))}, six minutes later ${right}`)
  void readFileSync; void basename
}
process.exitCode = bad ? 1 : 0
