/**
 * Production renderer JS budget (Gauge, 2026-11-19).
 *
 * Sums every `.js` file under `out/renderer` after `npx electron-vite build`.
 * Fails when the total is above the measured budget. A missing build fails too,
 * so a green result always means a real production bundle was measured.
 *
 * Run: `node scripts/check-renderer-bytes.mjs`
 */
import { readdirSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const RENDERER_JS_BUDGET_BYTES = 5_207_419
const RENDERER_OUT = 'out/renderer'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')

/** Byte size of every `.js` file under `dir`, including nested folders. */
export function rendererJsBytes(dir) {
  let total = 0
  const visit = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name)
      if (entry.isDirectory()) visit(path)
      else if (entry.name.endsWith('.js')) total += statSync(path).size
    }
  }
  visit(dir)
  return total
}

/**
 * @param {number} bytes
 * @param {number} [budget]
 * @returns {string | null} error text, or null when the bundle is within budget
 */
export function rendererBudgetError(bytes, budget = RENDERER_JS_BUDGET_BYTES) {
  if (!Number.isFinite(bytes) || bytes < 0) return `renderer JS byte count is not a usable number: ${bytes}`
  if (bytes > budget) return `renderer JS is ${bytes} bytes, budget is ${budget} bytes`
  return null
}

function main() {
  const dir = join(repoRoot, RENDERER_OUT)
  let bytes
  try {
    bytes = rendererJsBytes(dir)
  } catch (error) {
    console.error(`renderer JS budget: no production build at ${RENDERER_OUT} (${error instanceof Error ? error.message : error})`)
    process.exit(1)
  }
  const problem = rendererBudgetError(bytes)
  if (problem) {
    console.error(`renderer JS budget: ${problem}`)
    process.exit(1)
  }
  console.log(`renderer JS budget: ${bytes} bytes, within ${RENDERER_JS_BUDGET_BYTES}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
