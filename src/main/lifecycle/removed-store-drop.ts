/**
 * Deletes leftover files from the removed Microsoft 365 research connector, link handoff, routines,
 * suggestion cards and other retired features. Other files in the same folder, including routine-notes, are left alone. A bad root
 * or a file that cannot be removed does not throw: the next launch tries again.
 */
import { rm } from 'node:fs/promises'
import path from 'node:path'

const FILES = [
  'm365-research.json',
  'm365-research.json.tmp',
  'handoff-nonces.json',
  'key-mcp-clickup.bin',
  'key-mcp-clickup-refresh.bin',
  'key-mcp-clickup-client.bin',
  'key-mcp-plane.bin',
  'key-mcp-plane-refresh.bin',
  'key-mcp-plane-client.bin'
] as const
const DIRS = ['routines', 'suggestions', 'dictation-recovery'] as const

export async function dropRemovedConnectorStores(root: string): Promise<void> {
  if (typeof root !== 'string' || root.trim() === '') return
  const resolved = path.resolve(root)
  if (resolved === path.parse(resolved).root) return
  await Promise.all(
    [...FILES, ...DIRS].map((name) =>
      rm(path.join(resolved, name), { recursive: true, force: true }).catch(() => {
        // A locked leftover must not stop launch.
      })
    )
  )
}
