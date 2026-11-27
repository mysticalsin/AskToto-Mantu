/** Read a sample report and exit 0 pass, 1 fail, 2 unknown. Does not launch the app. */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { checkBudget } from './process-budget.mjs'

export async function runCheckCli(argv, readReport) {
  const reportPath = argv[0]
  if (!reportPath) return { exitCode: 2, text: 'unknown: pass the report path\n' }
  let report
  try {
    report = JSON.parse(await readReport(reportPath))
  } catch {
    return { exitCode: 2, text: 'unknown: report is not JSON\n' }
  }
  const result = checkBudget(report)
  const text = `${JSON.stringify(result)}\n`
  const exitCode = result.status === 'pass' ? 0 : result.status === 'fail' ? 1 : 2
  return { exitCode, text }
}

async function main() {
  const checked = await runCheckCli(process.argv.slice(2), (path) => readFile(path, 'utf8'))
  process.stdout.write(checked.text)
  process.exitCode = checked.exitCode
}

const entry = process.argv[1]
if (entry && fileURLToPath(import.meta.url) === entry) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : 'check failed'
    process.stderr.write(`unknown: ${message}\n`)
    process.exitCode = 2
  })
}
