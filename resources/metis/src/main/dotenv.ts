import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

function missingEnvFile(err: unknown): boolean {
  const code = (err as { code?: string }).code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/** Minimal .env loader (no dep): dev convenience; production uses the in-app key. */
export async function loadDotEnv(appPath: string): Promise<void> {
  for (const p of [join(process.cwd(), '.env'), join(appPath, '.env')]) {
    let text: string
    try {
      text = await readFile(p, 'utf8')
    } catch (err) {
      // A missing file tries the next path. An existing file that cannot be read stops, so a later
      // file cannot override the one the process was meant to load.
      if (missingEnvFile(err)) continue
      break
    }
    for (const line of text.split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '')
    }
    break
  }
}
