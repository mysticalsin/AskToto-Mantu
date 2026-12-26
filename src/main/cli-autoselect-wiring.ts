/**
 * Production wiring for cli-autoselect.ts: the real zero-token session probe, the settings store, the org allowlist,
 * and a small file that remembers which CLIs were already offered (so a Disconnect sticks). Single-flighted and
 * throttled: boot, onboarding and the Settings tab can all ask within seconds of each other.
 */
import { app } from 'electron'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { CLI_PROVIDER_IDS, isCliProviderId, type CliProviderId } from '@shared/ask-routing'
import { checkCliSession } from './cli'
import { autoSelectCli, type OfferedStore } from './cli-autoselect'
import { getAllowedProviders, getSettings, setSettings } from './store'

const RECHECK_MS = 30_000
let inflight: Promise<boolean> | null = null
let checkedAt = 0

export function fileOfferedStore(path: string): OfferedStore {
  const read = async (): Promise<Set<CliProviderId>> => {
    try {
      const raw: unknown = JSON.parse(await readFile(path, 'utf8'))
      return new Set(Array.isArray(raw) ? raw.filter((x): x is CliProviderId => isCliProviderId(String(x))) : [])
    } catch {
      return new Set()
    }
  }
  const save = async (set: Set<CliProviderId>): Promise<void> => {
    try {
      const tmp = path + '.tmp'
      await writeFile(tmp, JSON.stringify(CLI_PROVIDER_IDS.filter((id) => set.has(id))))
      await rename(tmp, path)
    } catch {
      /* the offer is only a courtesy memory */
    }
  }
  return {
    has: async (id) => (await read()).has(id),
    add: async (id) => {
      const set = await read()
      set.add(id)
      await save(set)
    },
    delete: async (id) => {
      const set = await read()
      if (set.delete(id)) await save(set)
    }
  }
}

/** Resolves true when settings changed. Never rejects. */
export function autoSelectCliSessions(now = Date.now()): Promise<boolean> {
  if (inflight) return inflight
  if (now - checkedAt < RECHECK_MS) return Promise.resolve(false)
  checkedAt = now
  inflight = autoSelectCli({
    probe: checkCliSession,
    read: () => {
      const s = getSettings()
      return { cliConnected: s.cliConnected, lastClickedCli: s.lastClickedCli, provider: s.provider }
    },
    write: (patch) => void setSettings(patch),
    offered: fileOfferedStore(join(app.getPath('userData'), 'cli-autoselect.json')),
    allowed: getAllowedProviders
  })
    .then((r) => r.changed)
    .catch(() => false)
    .finally(() => {
      inflight = null
    })
  return inflight
}
