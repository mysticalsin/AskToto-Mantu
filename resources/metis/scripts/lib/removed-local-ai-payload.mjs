// removed-local-ai-payload.mjs — Local AI is removed from the product, so a package must carry no trace
// of its runtime or weights. Lists every such path under a packaged resources root, relative and
// slash-separated, so the packaging gate can fail on a stale build tree or a regressed builder config.
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const REMOVED_ROOTS = new Set(['llama', 'local-llm', 'local-ai'])
const REMOVED_BINARIES = new Set(['llama-server', 'llama-server.exe'])

function isRemovedFile(name) {
  return name.toLowerCase().endsWith('.gguf') || REMOVED_BINARIES.has(name)
}

function walk(dir, relative, found) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = relative ? `${relative}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      if (!relative && REMOVED_ROOTS.has(entry.name)) found.push(path)
      walk(join(dir, entry.name), path, found)
    } else if (isRemovedFile(entry.name)) {
      found.push(path)
    }
  }
}

/** @param {string} resourcesRoot @returns {string[]} */
export function findRemovedLocalAiPayload(resourcesRoot) {
  if (!existsSync(resourcesRoot)) return []
  const found = []
  walk(resourcesRoot, '', found)
  return found
}
