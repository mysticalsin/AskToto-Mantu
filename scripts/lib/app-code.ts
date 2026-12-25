import { readdirSync } from 'node:fs'
import { join } from 'node:path'

/** The app's own code files, as paths from the repository root: no tests, no test helpers, no fixtures. */
export const appCode = (repo: string, dir = 'src'): string[] =>
  readdirSync(join(repo, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`
    if (entry.isDirectory()) return /^(?:test-helpers|fixtures)$/.test(entry.name) ? [] : appCode(repo, path)
    return /\.(?:ts|tsx|html)$/.test(entry.name) && !/\.(?:test|fixture)\./.test(entry.name) ? [path] : []
  })
