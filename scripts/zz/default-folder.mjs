// Which test files, run by a small stand-in without the project's own isolation, reach the default meetings folder?
// Each one gets a home of its own with a made-up OneDrive in it; afterwards the made-up folder is compared.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
const names = readFileSync('scripts/zz/names.txt', 'utf8').split('\n').filter((n) => n && existsSync(n))
const stubs = readFileSync('scripts/zz/stubs.json', 'utf8')
const day = 86_400_000
const meeting = (ago, title) => {
  const d = new Date(Date.now() - ago * day)
  const s = d.toISOString()
  return [s.slice(0, 10) + '_' + s.slice(11, 19).replace(/:/g, '') + '-' + title.toLowerCase().replace(/ /g, '-') + '.md',
    ['---', 'type: meeting-transcript', 'source: Métis', 'title: "' + title + '"', 'date: ' + s, 'mode: "general"', 'duration_min: 30', 'participants: ["Dana Reyes"]', '---', '', '# ' + title, '', '## Transcript', '', '**Them** [00:01]: Dana Reyes will send the price list on Monday.', ''].join('\n')]
}
const seed = (home) => {
  const root = join(home, 'Library', 'CloudStorage', 'OneDrive-Test')
  const folder = join(root, 'Métis Meetings')
  mkdirSync(join(folder, '.brain', 'people'), { recursive: true })
  mkdirSync(join(home, 'Documents'), { recursive: true })
  for (const [n, t] of [meeting(0.1, 'Weekly one'), meeting(40, 'Weekly two'), meeting(400, 'Weekly three')]) writeFileSync(join(folder, n), t)
  writeFileSync(join(folder, '.brain', 'index.json'), JSON.stringify({ version: 1, meetings: {}, people: {}, updatedAt: new Date().toISOString() }))
  writeFileSync(join(folder, '.brain', 'people', 'dana-reyes.md'), '# Dana Reyes\n')
  writeFileSync(join(folder, 'README.md'), 'kept\n')
  return home
}
const tree = (home) => {
  const out = new Map()
  const walk = (dir) => { for (const e of readdirSync(dir, { withFileTypes: true })) { const p = join(dir, e.name); if (e.isDirectory()) { out.set(relative(home, p) + '/', { h: 'dir', m: 0 }); walk(p) } else if (e.isFile()) { const s = statSync(p); out.set(relative(home, p), { h: createHash('sha1').update(readFileSync(p)).digest('hex'), m: s.mtimeMs }) } } }
  walk(home)
  return out
}
// Read times are put back three days; the time of change is taken after that, because setting times rounds it.
const age = (home, before) => { const old = new Date(Date.now() - 3 * day); for (const [k, v] of before) if (!k.endsWith('/')) { const p = join(home, k); utimesSync(p, old, statSync(p).mtime); v.m = statSync(p).mtimeMs } }
const read = (home, keys) => keys.filter((k) => { try { return !k.endsWith('/') && Date.now() - statSync(join(home, k)).atimeMs < day } catch { return false } })
const one = (name) => new Promise((done) => {
  const home = seed(mkdtempSync(join(tmpdir(), 'home-')))
  const out = mkdtempSync(join(tmpdir(), 'out-'))
  const before = tree(home); age(home, before)
  let text = ''
  const p = spawn(process.execPath, ['scripts/zz/probe.mjs', name], { env: { ...process.env, HOME: home, OUT: out, STUBS: stubs } })
  p.stdout.on('data', (d) => { text += d }); p.stderr.on('data', (d) => { text += d })
  p.on('close', () => {
    const seen = read(home, [...before.keys()])
    const after = tree(home)
    const made = [...after.keys()].filter((k) => !before.has(k))
    const gone = [...before.keys()].filter((k) => !after.has(k))
    const other = [...before.keys()].filter((k) => after.has(k) && (after.get(k).h !== before.get(k).h || after.get(k).m !== before.get(k).m))
    rmSync(home, { recursive: true, force: true }); rmSync(out, { recursive: true, force: true })
    done({ name, made, gone, other, seen, says: (text.match(/passed \d+ failed \d+/) || ['no result'])[0] })
  })
})
const rows = []
let next = 0
await Promise.all(Array.from({ length: 4 }, async () => { while (next < names.length) rows.push(await one(names[next++])) }))
rows.sort((a, b) => a.name.localeCompare(b.name))
const short = (list) => list.slice(0, 9).map((k) => k.replace('Library/CloudStorage/OneDrive-Test/Métis Meetings/', '~M/')).join(' | ') + (list.length > 9 ? ' … ' + list.length : '')
console.log('files run', rows.length, 'without a result', rows.filter((r) => r.says === 'no result').length)
for (const r of rows) if (r.made.length || r.gone.length || r.other.length) console.log('WROTE', r.name, '(' + r.says + ')', r.made.length ? '\n   made ' + short(r.made) : '', r.gone.length ? '\n   GONE ' + short(r.gone) : '', r.other.length ? '\n   changed ' + short(r.other) : '')
for (const r of rows) if (r.seen.length && !(r.made.length || r.gone.length || r.other.length)) console.log('READ', r.name, '(' + r.says + ')', short(r.seen))
console.log('wrote', rows.filter((r) => r.made.length || r.gone.length || r.other.length).length, 'deleted', rows.filter((r) => r.gone.length).length, 'only read', rows.filter((r) => r.seen.length && !(r.made.length || r.gone.length || r.other.length)).length)
