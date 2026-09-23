import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type { Settings } from '@shared/ipc'
import { AccountEntitySchema, PersonEntitySchema } from '@shared/brain'
import { decodeSaved } from '../transcripts'
import { brainDir } from './store'

// This is a read-only, best-effort ASR hint. It must not use store.readPerson/readAccount: their
// synchronous readSavedFile path can wait indefinitely for a OneDrive Files-On-Demand placeholder,
// freezing Electron's main thread before the renderer can announce it is ready. The authoritative
// brain store is deliberately unchanged, so a cloud-only entity is never mistaken for deleted data.
const NAME_BUDGET_MS = 1000
const loads = new Map<string, { names: Set<string>; done: Promise<void> }>()

async function scanNames(folder: string, names: Set<string>): Promise<void> {
  for (const [kind, schema] of [
    ['person', PersonEntitySchema],
    ['account', AccountEntitySchema]
  ] as const) {
    const dir = join(folder, 'entities', kind)
    let files: string[]
    try {
      files = (await fs.readdir(dir)).filter((name) => name.endsWith('.json')).sort()
    } catch {
      continue // empty/absent/temporarily unavailable; never modify the source
    }
    for (const file of files) {
      if (names.size >= 500) return
      const path = join(dir, file)
      try {
        const st = await fs.lstat(path)
        if (!st.isFile()) continue
        // On macOS a nonempty OneDrive dataless placeholder has no allocated blocks. Avoid opening
        // it at all; this metadata-only hint path may omit a name until OneDrive hydrates the file.
        if (process.platform === 'darwin' && st.size > 0 && st.blocks === 0) continue
        const raw = decodeSaved(await fs.readFile(path))
        const parsed = schema.safeParse(JSON.parse(raw))
        if (parsed.success && parsed.data.name) names.add(parsed.data.name)
      } catch {
        // A single cloud/offline/corrupt entity must not stop other names from loading.
      }
    }
  }
}

export async function readEntityNamesForAsr(settings: Settings): Promise<{ names: string[] }> {
  const folder = brainDir(settings)
  let load = loads.get(folder)
  if (!load) {
    const names = new Set<string>()
    const done = scanNames(folder, names)
    load = { names, done }
    loads.set(folder, load)
    void done.finally(() => {
      if (loads.get(folder) === load) loads.delete(folder)
    })
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      load.done,
      new Promise<void>((resolve) => { timer = setTimeout(resolve, NAME_BUDGET_MS) })
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
  return { names: [...load.names] }
}
