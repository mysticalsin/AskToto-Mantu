import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const file = process.argv[2]
if (!file || !path.isAbsolute(file)) {
  process.stderr.write('spotlight-ref: usage: node print-policy.mjs <absolute path to server.mjs>\n')
  process.exit(2)
}

let bytes
try {
  bytes = readFileSync(file)
} catch {
  process.stderr.write('spotlight-ref: refused: server file unreadable\n')
  process.exit(2)
}
const sha256 = createHash('sha256').update(bytes).digest('hex')
const entry = {
  command: { path: file, sha256, args: [] },
  tools: ['search_references', 'get_reference'],
  label: 'Spotlight Ref',
  catalog: 'spotlight-ref'
}
process.stdout.write(`${JSON.stringify(entry)}\n`)
