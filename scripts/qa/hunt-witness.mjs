// A clock outside the app, on its own thread, and a record of every process (hunt-snap.ps1) from outside the app's job.
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { parentPort } from 'node:worker_threads'
const gaps = []
let last = performance.now()
setInterval(() => {
  const now = performance.now()
  if (now - last > 120) gaps.push({ ms: Math.round(now - last), endedAt: Date.now() })
  last = now
}, 20)
const lines = []
let rest = ''
const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', fileURLToPath(new URL('./hunt-snap.ps1', import.meta.url))], { stdio: ['ignore', 'pipe', 'inherit'] })
child.stdout.on('data', (data) => {
  const parts = (rest + data).split(/\r?\n/)
  rest = parts.pop()
  lines.push(...parts.filter(Boolean))
  if (lines.length > 3000) lines.splice(0, lines.length - 3000)
})
parentPort.on('message', ({ from, to }) =>
  parentPort.postMessage({
    gaps: gaps.filter((g) => g.endedAt >= from && g.endedAt - g.ms <= to),
    lines: lines.filter((line) => { const at = Number(line.split('|', 1)[0]); return at >= from && at <= to })
  })
)
