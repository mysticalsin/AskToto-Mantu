// Throwaway: does a disk report a change time after the modified one, and does it move when only the content changes?
// node zz-change.cjs "<name>=<folder>" …
const fs = require('node:fs'), path = require('node:path'), { randomBytes } = require('node:crypto'), { execFileSync } = require('node:child_process')
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const win = process.platform === 'win32'
/** The modified time put back exactly: Node's utimes only knows milliseconds. */
const change = (file, bytes) => {
  if (win) {
    const ps = `$p=$env:F; $t=[IO.File]::GetLastWriteTimeUtc($p); [IO.File]::WriteAllBytes($p,[Convert]::FromBase64String($env:B)); [IO.File]::SetLastWriteTimeUtc($p,$t)`
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { env: { ...process.env, F: file, B: bytes.toString('base64') } })
  } else {
    const st = fs.statSync(file, { bigint: true })
    const ref = `${file}.ref`; execFileSync('/usr/bin/touch', ['-r', file, ref]); fs.writeFileSync(file, bytes); execFileSync('/usr/bin/touch', ['-r', ref, file]); fs.unlinkSync(ref)
    void st
  }
}
const ways = {
  'plain write': async (f, b) => fs.writeFileSync(f, b),
  'write, rename': async (f, b) => { fs.writeFileSync(`${f}.t`, b); fs.renameSync(`${f}.t`, f) },
  'as before 2.12 (await write, await rename)': async (f, b) => { await fs.promises.writeFile(`${f}.t`, b, { mode: 0o600 }); await fs.promises.rename(`${f}.t`, f) },
  'as now (synced, then renamed)': async (f, b) => { const h = await fs.promises.open(`${f}.t`, 'wx', 0o600); await h.writeFile(b); await h.sync(); await h.close(); await fs.promises.rename(`${f}.t`, f) },
  'written, renamed 40 ms later': async (f, b) => { fs.writeFileSync(`${f}.t`, b); await wait(40); fs.renameSync(`${f}.t`, f) },
  'made read-only later': async (f, b) => { fs.writeFileSync(f, b); await wait(40); fs.chmodSync(f, 0o444); fs.chmodSync(f, 0o644) },
  'modified time set to yesterday': async (f, b) => { fs.writeFileSync(f, b); const t = new Date(Date.now() - 86_400_000); fs.utimesSync(f, t, t) },
}
;(async () => {
  for (const arg of process.argv.slice(2)) {
    const [name, dir] = [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)]
    try {
      fs.mkdirSync(dir, { recursive: true })
      console.log(`== ${name}`)
      let k = 0
      for (const [way, write] of Object.entries(ways)) {
        const n = /40 ms|later|yesterday/.test(way) ? 20 : 300
        const sub = path.join(dir, `w${k++}`); fs.mkdirSync(sub)
        const files = []
        for (let i = 0; i < n; i++) { const f = path.join(sub, `m${i}.md`); await write(f, randomBytes(3000)); files.push(f) }
        const st = files.map((f) => fs.statSync(f))
        const count = (t) => st.filter(t).length
        console.log(`${way}: change time later ${count((s) => s.ctimeMs > s.mtimeMs)}, equal ${count((s) => s.ctimeMs === s.mtimeMs)}, earlier ${count((s) => s.ctimeMs < s.mtimeMs)} of ${n}; one file: modified ${st[0].mtimeMs}, changed ${st[0].ctimeMs}, disk ${st[0].dev}`)
        if (k === 1) {
          const f = files[0], a = fs.statSync(f)
          await wait(60)
          change(f, randomBytes(3000))
          const b = fs.statSync(f)
          console.log(`  content changed, same size, modified time put back exactly: modified ${a.mtimeMs === b.mtimeMs ? 'the same' : `${a.mtimeMs} -> ${b.mtimeMs}`}; change time ${a.ctimeMs === b.ctimeMs ? 'THE SAME' : `moved by ${(b.ctimeMs - a.ctimeMs).toFixed(3)} ms`}`)
        }
      }
      const d = fs.statSync(dir); console.log(`the folder itself: ${d.ctimeMs > d.mtimeMs ? 'later' : d.ctimeMs === d.mtimeMs ? 'equal' : 'earlier'}`)
    } catch (e) { console.log(`${name}: ${e.message}`) }
  }
})()
