// Throwaway: the stand-in for the command-line AI starts 1.5 s late, as on a busy PC.
import { readFileSync, writeFileSync } from 'node:fs'
const file = 'src/main/cli-warm.test.ts'
const text = readFileSync(file, 'utf8')
const first = "const FAKE = String.raw`"
if (text.split(first).length !== 2) throw new Error('the stand-in was not found once')
writeFileSync(file, text.replace(first, () => `${first}\nconst late = Date.now() + 1500; while (Date.now() < late);`))
console.log('the stand-in starts 1.5 s late')
