// Throwaway: how often a saved file reports its modified time as its change time, by the way it was written.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { randomBytes } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const { atomicSavedWrite } = require(path.resolve(process.argv[2]))
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'times-'))
const report = (name, files) => {
  const st = files.map((f) => fs.statSync(f))
  const same = st.filter((s) => s.ctimeMs === s.mtimeMs).length
  const apart = st.map((s) => s.ctimeMs - s.mtimeMs).sort((a, b) => a - b)
  console.log(`${name}: change time equals modified time for ${same} of ${files.length}; apart by ${apart[0].toFixed(3)} / ${apart[files.length >> 1].toFixed(3)} / ${apart.at(-1).toFixed(3)} ms (least, middle, most)`)
}
const make = async (name, n, write) => {
  const dir = path.join(root, name.replace(/\W+/g, '-')); fs.mkdirSync(dir)
  const files = []
  for (let i = 0; i < n; i++) { const f = path.join(dir, `m${i}.md`); await write(f, randomBytes(6000)); files.push(f) }
  report(name, files)
  return files
}
;(async () => {
  await make('written then renamed, as my test library', 1000, (f, b) => { fs.writeFileSync(`${f}.tmp`, b); fs.renameSync(`${f}.tmp`, f) })
  const saved = await make('saved by the app itself', 400, (f, b) => atomicSavedWrite(f, b))
  await make('saved by the app itself, over an older one', 200, async (f, b) => { fs.writeFileSync(f, 'old'); await atomicSavedWrite(f, b) })
  await make('plain write, no rename', 400, (f, b) => fs.writeFileSync(f, b))
  // What a sync program does: it sets the modified time to the one of the original.
  await make('modified time set back, as a sync program does', 200, (f, b) => { fs.writeFileSync(f, b); const t = new Date(Date.now() - 86_400_000); fs.utimesSync(f, t, t) })
  // Does the change time move when only the content changes and the modified time is put back?
  const f = saved[0], before = fs.statSync(f)
  await new Promise((r) => setTimeout(r, 50))
  const b = fs.readFileSync(f); b[0] ^= 1; const fd = fs.openSync(f, 'r+'); fs.writeSync(fd, b, 0, b.length, 0); fs.closeSync(fd); fs.utimesSync(f, before.atime, before.mtime)
  const after = fs.statSync(f)
  console.log(`content changed, size kept, modified time put back: modified ${before.mtimeMs} -> ${after.mtimeMs}, changed ${before.ctimeMs} -> ${after.ctimeMs}`)
  // An attribute alone, as a sync program marks a file.
  const g = saved[1], g0 = fs.statSync(g); await new Promise((r) => setTimeout(r, 50))
  if (process.platform === 'win32') execFileSync('attrib', ['+A', '-I', g]); else fs.chmodSync(g, 0o640)
  const g1 = fs.statSync(g)
  console.log(`only an attribute changed: modified moved ${g1.mtimeMs - g0.mtimeMs} ms, change time moved ${g1.ctimeMs - g0.ctimeMs} ms`)
})()
