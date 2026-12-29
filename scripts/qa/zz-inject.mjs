// Throwaway: node scripts/qa/zz-inject.mjs out/main
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isHostedRunner } from './lib/windows-host.mjs'

if (!isHostedRunner()) throw new Error('only on a hosted runner')
const out = resolve(process.argv[2])
copyFileSync(fileURLToPath(new URL('./zz-start.cjs', import.meta.url)), join(out, 'zz-start.cjs'))
const file = join(out, 'index.js')
const text = readFileSync(file, 'utf8')
const strict = '"use strict";'
const at = text.startsWith(strict) ? strict.length : 0
const line = 'require("./zz-start.cjs");'
if (!text.includes(line)) writeFileSync(file, text.slice(0, at) + line + text.slice(at))
console.log('added to', file, text.length)
