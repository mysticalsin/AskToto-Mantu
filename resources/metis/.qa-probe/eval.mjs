// Usage: node .qa-probe/eval.mjs <file.js | -e "expr"> [shot.png]
// Evaluates a JS expression (may be async IIFE) in the Métis main page on CDP port 9335 and prints JSON.
import { readFileSync } from 'node:fs'
import { attach, findPage } from '../scripts/qa/lib/app-driver.mjs'
const [, , a, b2, shot] = process.argv
const code = a === '-e' ? b2 : readFileSync(a, 'utf8')
const shotPath = a === '-e' ? shot : b2
const b = await attach('http://127.0.0.1:9335')
const page = await findPage(b, (p) => p.url().includes('index.html'), 'main page')
let out
try { out = await page.evaluate(code) } catch (e) { out = { error: String(e) } }
console.log(JSON.stringify(out, null, 1))
if (shotPath) await page.screenshot({ path: shotPath })
await b.close().catch(() => {}); process.exit(0)
