import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { z } from 'zod'

export type MeetingSendChoice = 'agree' | 'decline'

interface ConsentStore {
  choices: Record<string, MeetingSendChoice>
  aliases: Record<string, string>
}

const empty = (): ConsentStore => ({ choices: {}, aliases: {} })

let filePath: string | null = null
let cache: ConsentStore | null = null
const armed = new Set<string>()
const waitingIngest = new Map<string, string>()
const heldImports = new Map<string, () => Promise<void>>()

export const MeetingSendConsentReadSchema = z.object({ id: z.string().max(300) }).strict()
export const MeetingSendConsentWriteSchema = z
  .object({ id: z.string().min(1).max(300), choice: z.enum(['agree', 'decline']) })
  .strict()

/** Point the durable grant at the userData file. A path already set (tests) is left alone. */
export function ensureMeetingSendConsentFile(path: string): void {
  if (filePath || !path) return
  filePath = path
  cache = null
}

export function setMeetingSendConsentPathForTests(path: string | null): void {
  filePath = path
  cache = null
  armed.clear()
  waitingIngest.clear()
  heldImports.clear()
}

export function reloadMeetingSendConsentFromDisk(): void {
  cache = null
}

function load(): ConsentStore {
  if (cache) return cache
  if (!filePath) {
    cache = empty()
    return cache
  }
  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<ConsentStore>
    const choices: Record<string, MeetingSendChoice> = {}
    for (const [key, value] of Object.entries(raw.choices ?? {})) {
      if (value === 'agree' || value === 'decline') choices[key] = value
    }
    const aliases: Record<string, string> = {}
    for (const [key, value] of Object.entries(raw.aliases ?? {})) {
      if (typeof value === 'string' && value) aliases[key] = value
    }
    cache = { choices, aliases }
  } catch {
    cache = empty()
  }
  return cache
}

function persist(): void {
  if (!filePath || !cache) return
  mkdirSync(dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(cache))
  renameSync(tmp, filePath)
}

function linkedIds(id: string): string[] {
  const store = load()
  const out = new Set<string>()
  if (id) out.add(id)
  const direct = store.aliases[id]
  if (direct) out.add(direct)
  for (const [from, to] of Object.entries(store.aliases)) {
    if (from === id || to === id) {
      out.add(from)
      out.add(to)
    }
  }
  return [...out]
}

export function meetingSendChoice(id: string): MeetingSendChoice | null {
  if (!id) return null
  const store = load()
  for (const key of linkedIds(id)) {
    const choice = store.choices[key]
    if (choice === 'agree' || choice === 'decline') return choice
  }
  return null
}

export function meetingSendAgreed(id: string): boolean {
  return meetingSendChoice(id) === 'agree'
}

export function meetingSendDeclined(id: string): boolean {
  return meetingSendChoice(id) === 'decline'
}

export function setMeetingSendChoice(id: string, choice: MeetingSendChoice): string[] {
  if (!id) return []
  const store = load()
  const ids = linkedIds(id)
  for (const key of ids) store.choices[key] = choice
  persist()
  for (const key of ids) {
    armed.delete(key)
    if (choice === 'decline') {
      waitingIngest.delete(key)
      heldImports.delete(key)
    }
  }
  return ids
}

/** Remember that two ids are the same meeting so one Agree covers the live start and the saved file. */
export function aliasMeetingSend(fromId: string, toId: string): void {
  if (!fromId || !toId || fromId === toId) return
  const store = load()
  store.aliases[fromId] = toId
  const choice = store.choices[fromId] ?? store.choices[toId]
  if (choice) {
    store.choices[fromId] = choice
    store.choices[toId] = choice
  }
  persist()
  const path = waitingIngest.get(fromId) ?? waitingIngest.get(toId)
  if (path) {
    waitingIngest.set(fromId, path)
    waitingIngest.set(toId, path)
  }
}

export function armMeetingSend(id: string): void {
  if (!id || meetingSendChoice(id)) return
  armed.add(id)
}

export function armedMeetingSendIds(): string[] {
  return [...armed]
}

/** Skip, close and quit: every armed meeting with no choice becomes a durable Don't send. */
export function declineArmedMeetingSends(): string[] {
  const ids = [...armed]
  for (const id of ids) setMeetingSendChoice(id, 'decline')
  return ids
}

export function noteIngestWaiting(id: string, file: string): void {
  if (!id || !file || meetingSendAgreed(id) || meetingSendDeclined(id)) return
  waitingIngest.set(id, file)
  armMeetingSend(id)
}

export function takeConsentedIngestPaths(): string[] {
  const paths: string[] = []
  for (const [id, file] of [...waitingIngest]) {
    if (!meetingSendAgreed(id)) continue
    waitingIngest.delete(id)
    paths.push(file)
  }
  return [...new Set(paths)]
}

export function holdImportUntilAgree(id: string, run: () => Promise<void>): void {
  if (!id || meetingSendDeclined(id)) return
  if (meetingSendAgreed(id)) {
    void run()
    return
  }
  heldImports.set(id, run)
  armMeetingSend(id)
}

export async function flushConsentedImports(): Promise<void> {
  const runs: Array<() => Promise<void>> = []
  for (const [id, run] of [...heldImports]) {
    if (!meetingSendAgreed(id)) continue
    heldImports.delete(id)
    runs.push(run)
  }
  for (const run of runs) await run()
}
