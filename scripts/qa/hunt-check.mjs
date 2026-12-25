// Throwaway branch. Shows within two minutes whether the recorder works on this machine.
import { Worker } from 'node:worker_threads'
const from = Date.now()
const witness = new Worker(new URL('./hunt-witness.mjs', import.meta.url))
await new Promise((done) => setTimeout(done, 12_000))
const answer = await new Promise((done) => (witness.once('message', done), witness.postMessage({ from, to: Date.now() })))
console.log(`${answer.lines.length} lines, gaps ${JSON.stringify(answer.gaps)}`)
for (const line of answer.lines.slice(-4)) console.log(line.slice(0, 900))
process.exit(answer.lines.length >= 40 && answer.lines.some((line) => /\|cpu:\d/.test(line) && /node\.exe/.test(line)) ? 0 : 1)
