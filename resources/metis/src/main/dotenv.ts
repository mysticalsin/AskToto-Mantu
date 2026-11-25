import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** Minimal .env loader (no dep): dev convenience; production uses the in-app key. */
export function loadDotEnv(appPath: string): void {
  for (const p of [join(process.cwd(), '.env'), join(appPath, '.env')]) {
    if (!existsSync(p)) continue
    try {
      for (const line of readFileSync(p, 'utf8').split('\n')) {
        const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
        if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '')
      }
    } catch {
      /* ignore */
    }
    break
  }
}
