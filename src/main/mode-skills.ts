import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ConversationMode } from '@shared/ipc'
import type { AskCavemanLevel } from '@shared/caveman-ask'
import {
  CAVEMAN_SKILL_ID,
  composeLockedSkillsAppendix,
  emptyOverlayLock,
  HUMANIZER_SKILL_ID,
  isBuiltinConversationMode,
  ModeSkillIntegrityError,
  modeSkillLock,
  overlaySkillRelPath,
  parseSkillHeader,
  type LoadedSkill,
  type ModeSkillId,
  type ModeSkillLock
} from '@shared/mode-skills'
import { knownToExist } from './infra/storage/known-files'

export function sha256Utf8(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex')
}

export function verifySkillRaw(
  expectedId: ModeSkillId,
  raw: string,
  lock: ModeSkillLock = modeSkillLock()
): LoadedSkill {
  if (raw.includes('\r')) {
    throw new ModeSkillIntegrityError(expectedId, 'CR in file; skills must be LF-only')
  }
  const entry = lock.skills[expectedId]
  if (!entry) throw new ModeSkillIntegrityError(expectedId, 'not in lock')
  const digest = sha256Utf8(raw)
  if (digest !== entry.sha256) {
    throw new ModeSkillIntegrityError(expectedId, 'hash mismatch')
  }
  const header = parseSkillHeader(raw)
  if (header.id !== expectedId) {
    throw new ModeSkillIntegrityError(expectedId, `header id ${header.id} != ${expectedId}`)
  }
  if (header.version !== entry.version) {
    throw new ModeSkillIntegrityError(expectedId, `header version ${header.version} != lock ${entry.version}`)
  }
  if (!header.locked) {
    throw new ModeSkillIntegrityError(expectedId, 'header locked is not true')
  }
  if (!header.body.trim()) {
    throw new ModeSkillIntegrityError(expectedId, 'empty body')
  }
  return {
    id: expectedId,
    version: header.version,
    path: entry.path,
    sha256: digest,
    body: header.body,
    raw
  }
}

let skillsRootOverride: string | null = null
let overlayRoot: string | null = null
let shippedRoot: string | null = null
const cache = new Map<string, LoadedSkill>()
/** Path -> what that skills file held; null: there is no such file. */
let texts = new Map<string, string | null>()

/** The next question reads the files again. */
function forget(): void {
  cache.clear()
  texts = new Map() // a new one: readSkillsAhead may still be filling the old one
}

export function setModeSkillsRootForTests(root: string | null): void {
  skillsRootOverride = root
  forget()
}

export function setModeSkillsOverlayRoot(root: string | null): void {
  overlayRoot = root
  forget()
}

export function clearModeSkillsCacheForTests(): void {
  forget()
}

const isMissing = (error: unknown): boolean =>
  ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException)?.code ?? '')

function textOf(path: string): string | null {
  let text = texts.get(path)
  if (text !== undefined) return text
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    if (!isMissing(error)) throw error
    text = null
  }
  texts.set(path, text)
  return text
}

/**
 * Reads every skill, and the company's own versions of them, after start. A question needs them at once and cannot wait:
 * read then, they hold the whole app while the disk does not answer. What cannot be read now is left to the question,
 * which says why.
 */
export async function readSkillsAhead(): Promise<void> {
  const into = texts
  const root = resolveSkillsRoot()
  const overlay = overlayRoot
  const shipped = Object.entries(lock().skills)
  const paths = shipped.map(([, entry]) => join(root, entry.path))
  if (overlay) paths.push(overlayLockPath(overlay), ...shipped.map(([id]) => join(overlay, overlaySkillRelPath(id))))
  for (const path of paths) {
    const text = await readFile(path, 'utf8').catch((error: unknown) => (isMissing(error) ? null : undefined))
    if (text !== undefined && !into.has(path)) into.set(path, text)
  }
}

function findRepoRoot(startDir: string): string | null {
  let dir = startDir
  for (let i = 0; i < 8; i++) {
    if (knownToExist(join(dir, 'package.json')) && knownToExist(join(dir, 'skills', 'humanizer', 'SKILL.md'))) {
      return dir
    }
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

export function resolveSkillsRoot(): string {
  if (skillsRootOverride) return skillsRootOverride
  shippedRoot ??= findShippedSkills()
  return shippedRoot ?? join(process.cwd(), 'skills')
}

/** Null when they were not found, which a disk without an answer looks like too: the next question looks again. */
function findShippedSkills(): string | null {
  const packaged =
    typeof process.resourcesPath === 'string' && process.resourcesPath ? join(process.resourcesPath, 'skills') : ''
  if (packaged && knownToExist(join(packaged, 'humanizer', 'SKILL.md'))) return packaged
  const here = typeof __dirname === 'string' && __dirname ? __dirname : dirname(fileURLToPath(import.meta.url))
  const repo = findRepoRoot(here)
  return repo && join(repo, 'skills')
}

function lock(): ModeSkillLock {
  return modeSkillLock()
}

const overlayLockPath = (root: string): string => join(root, 'lock.json')

function readOverlayLock(): ModeSkillLock {
  if (!overlayRoot) return emptyOverlayLock()
  try {
    const text = textOf(overlayLockPath(overlayRoot))
    return text === null ? emptyOverlayLock() : (JSON.parse(text) as ModeSkillLock)
  } catch {
    throw new ModeSkillIntegrityError('unknown', 'overlay lock unreadable')
  }
}

export function loadVerifiedSkill(id: ModeSkillId): LoadedSkill {
  try {
    return readVerifiedSkill(id)
  } catch (error) {
    // What was refused is read again at the next question: it may have been put right. The other skills stay read.
    const shipped = lock().skills[id]
    if (shipped) texts.delete(join(resolveSkillsRoot(), shipped.path))
    if (overlayRoot)
      for (const path of [overlayLockPath(overlayRoot), join(overlayRoot, overlaySkillRelPath(id))]) texts.delete(path)
    throw error
  }
}

function readVerifiedSkill(id: ModeSkillId): LoadedSkill {
  const overlay = overlayRoot
  const cacheKey = `${resolveSkillsRoot()}::${overlay ?? ''}::${id}`
  const hit = cache.get(cacheKey)
  if (hit) return hit
  if (overlay) {
    const oLock = readOverlayLock()
    const oEntry = oLock.skills[id]
    const raw = textOf(join(overlay, overlaySkillRelPath(id)))
    if (raw !== null || oEntry) {
      if (raw === null || !oEntry) {
        throw new ModeSkillIntegrityError(id, 'overlay present without matching lock')
      }
      const loaded = verifySkillRaw(id, raw, oLock)
      cache.set(cacheKey, loaded)
      return loaded
    }
  }
  const entry = lock().skills[id]
  if (!entry) throw new Error(`No lock entry for skill ${id}`)
  const abs = join(resolveSkillsRoot(), entry.path)
  const raw = textOf(abs)
  if (raw === null) throw new ModeSkillIntegrityError(id, `missing file ${abs}`)
  const loaded = verifySkillRaw(id, raw, lock())
  cache.set(cacheKey, loaded)
  return loaded
}

/**
 * Write a verified overlay skill + lock entry. Callers must already trust the bytes
 * (signed Operator pack). Tamper after write fails closed on the next load.
 */
export function applyOverlaySkillFile(id: ModeSkillId, raw: string): LoadedSkill {
  if (!overlayRoot) {
    throw new ModeSkillIntegrityError(id, 'overlay root not set')
  }
  if (raw.includes('\r')) {
    throw new ModeSkillIntegrityError(id, 'CR in file; skills must be LF-only')
  }
  const header = parseSkillHeader(raw)
  if (header.id !== id) {
    throw new ModeSkillIntegrityError(id, `header id ${header.id} != ${id}`)
  }
  if (!header.locked) {
    throw new ModeSkillIntegrityError(id, 'header locked is not true')
  }
  if (!header.body.trim()) {
    throw new ModeSkillIntegrityError(id, 'empty body')
  }
  const digest = sha256Utf8(raw)
  forget() // added to what the disk holds, not to what was last read
  const lock = readOverlayLock()
  lock.skills[id] = { path: overlaySkillRelPath(id), version: header.version, sha256: digest }
  mkdirSync(join(overlayRoot, id), { recursive: true })
  writeFileSync(join(overlayRoot, overlaySkillRelPath(id)), raw, 'utf8')
  writeFileSync(overlayLockPath(overlayRoot), `${JSON.stringify(lock, null, 2)}\n`, 'utf8')
  forget()
  return verifySkillRaw(id, raw, lock)
}

export function skillLockHashForMode(mode: ConversationMode): string {
  const shipped = lock()
  const overlay = overlayRoot ? readOverlayLock() : emptyOverlayLock()
  const parts: string[] = []
  const pick = (id: string): string => {
    const e = overlay.skills[id] ?? shipped.skills[id]
    return e ? `${id}:${e.version}:${e.sha256}` : id
  }
  if (isBuiltinConversationMode(mode)) parts.push(pick(mode))
  parts.push(pick(HUMANIZER_SKILL_ID))
  parts.push(pick(CAVEMAN_SKILL_ID))
  return sha256Utf8(parts.join('|')).slice(0, 16)
}

/** Locked appendix after the visible mode prompt. Custom modes: humanizer only. Typed Ask may add caveman. */
export function lockedSkillsAppendix(mode: ConversationMode, opts?: { caveman?: AskCavemanLevel }): string {
  const humanizer = loadVerifiedSkill(HUMANIZER_SKILL_ID)
  const cavemanLevel = opts?.caveman ?? 'off'
  const caveman = cavemanLevel === 'off' ? null : loadVerifiedSkill(CAVEMAN_SKILL_ID)
  if (isBuiltinConversationMode(mode)) {
    return composeLockedSkillsAppendix(
      mode,
      {
        modeSkill: loadVerifiedSkill(mode),
        humanizer,
        caveman
      },
      { caveman: cavemanLevel }
    )
  }
  return composeLockedSkillsAppendix(mode, { modeSkill: null, humanizer, caveman }, { caveman: cavemanLevel })
}
