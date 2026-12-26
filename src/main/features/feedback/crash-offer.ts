/**
 * Crash-report offer. Evidence is an unclean previous exit plus a newer crash log, a newer dump, or an
 * early death. `unknown` and a clean quit never offer. At most one offer per 24 hours after an ack.
 * Dump bytes are never read: a minidump can hold process memory.
 */
import { chmod, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { FEEDBACK_DUMPS_MAX, FEEDBACK_FILE_NAME } from '@shared/feedback-contract'

export const FEEDBACK_CRASH_ACK = 'feedback-crash-ack.json'
export const FEEDBACK_CRASH_OFFER_WINDOW_MS = 24 * 60 * 60 * 1000
/** Ignore stale crash artefacts older than 1 hour so a routine OS reboot/update never replays ancient logs. */
export const FEEDBACK_CRASH_EVIDENCE_MAX_AGE_MS = 60 * 60 * 1000

export interface CrashIo {
  readdir(path: string): Promise<string[]>
  stat(path: string): Promise<{ isDirectory(): boolean; size: number; mtimeMs: number }>
  readFile(path: string, encoding: 'utf8'): Promise<string>
  writeFile(path: string, data: string, options: { mode: number }): Promise<void>
  chmod(path: string, mode: number): Promise<void>
  mkdir(path: string, options: { recursive: boolean; mode: number }): Promise<string | undefined>
}

export const nodeCrashIo: CrashIo = { readdir, stat, readFile, writeFile, chmod, mkdir }

export interface CrashOfferDecision {
  prevShutdown: 'clean' | 'unclean' | 'unknown'
  earlyDeath: boolean
  evidenceMtimeMs: number | null
  ackAtMs: number | null
  nowMs: number
}

export function decideCrashOffer(input: CrashOfferDecision): boolean {
  if (input.prevShutdown !== 'unclean') return false
  if (input.ackAtMs !== null && input.nowMs - input.ackAtMs < FEEDBACK_CRASH_OFFER_WINDOW_MS) return false
  if (input.earlyDeath) return true
  if (input.evidenceMtimeMs === null) return false
  if (input.nowMs - input.evidenceMtimeMs > FEEDBACK_CRASH_EVIDENCE_MAX_AGE_MS) return false
  if (input.ackAtMs === null) return true
  return input.evidenceMtimeMs > input.ackAtMs
}

interface FoundDump {
  name: string
  bytes: number
  mtimeMs: number
}

async function walkDumps(io: CrashIo, dir: string, depth: number, found: FoundDump[]): Promise<void> {
  let names: string[]
  try {
    names = await io.readdir(dir)
  } catch {
    return
  }
  for (const name of names) {
    let info: { isDirectory(): boolean; size: number; mtimeMs: number }
    try {
      info = await io.stat(join(dir, name))
    } catch {
      continue
    }
    if (info.isDirectory()) {
      if (depth > 0) await walkDumps(io, join(dir, name), depth - 1, found)
    } else if (name.toLowerCase().endsWith('.dmp') && FEEDBACK_FILE_NAME.test(name)) {
      found.push({ name, bytes: info.size, mtimeMs: info.mtimeMs })
    }
  }
}

async function newestCrashLogMs(io: CrashIo, userData: string): Promise<number | null> {
  let newest: number | null = null
  for (const dir of [userData, join(userData, 'logs')]) {
    let names: string[]
    try {
      names = await io.readdir(dir)
    } catch {
      continue
    }
    for (const name of names) {
      if (!/^crash-.*\.log$/.test(name)) continue
      try {
        const info = await io.stat(join(dir, name))
        if (!info.isDirectory() && (newest === null || info.mtimeMs > newest)) newest = info.mtimeMs
      } catch {
        /* a file removed mid-scan is not evidence */
      }
    }
  }
  return newest
}

export async function crashMeta(
  userData: string,
  io: CrashIo = nodeCrashIo
): Promise<{ newestMs: number | null; dumps: { name: string; bytes: number; mtime: string }[] }> {
  const found: FoundDump[] = []
  await walkDumps(io, join(userData, 'Crashpad'), 1, found)
  found.sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name))
  const dumps = found.slice(0, FEEDBACK_DUMPS_MAX).map((dump) => ({
    name: dump.name,
    bytes: dump.bytes,
    mtime: new Date(dump.mtimeMs).toISOString()
  }))
  const logMs = await newestCrashLogMs(io, userData)
  const dumpMs = found.length > 0 ? found[0].mtimeMs : null
  const newestMs = logMs === null ? dumpMs : dumpMs === null ? logMs : Math.max(logMs, dumpMs)
  return { newestMs, dumps }
}

export async function readCrashAck(userData: string, io: CrashIo = nodeCrashIo): Promise<number | null> {
  try {
    const raw = await io.readFile(join(userData, FEEDBACK_CRASH_ACK), 'utf8')
    const parsed = JSON.parse(raw) as { ackAt?: unknown }
    if (typeof parsed.ackAt !== 'string') return null
    const ms = Date.parse(parsed.ackAt)
    return Number.isFinite(ms) ? ms : null
  } catch {
    return null
  }
}

export async function writeCrashAck(userData: string, nowMs: number, io: CrashIo = nodeCrashIo): Promise<void> {
  await io.mkdir(userData, { recursive: true, mode: 0o700 })
  const path = join(userData, FEEDBACK_CRASH_ACK)
  await io.writeFile(path, JSON.stringify({ ackAt: new Date(nowMs).toISOString() }), { mode: 0o600 })
  await io.chmod(path, 0o600)
}

export async function crashOffer(input: {
  userData: string
  prevShutdown: 'clean' | 'unclean' | 'unknown'
  earlyDeath: boolean
  nowMs: number
  io?: CrashIo
}): Promise<boolean> {
  const io = input.io ?? nodeCrashIo
  const [ackAtMs, meta] = await Promise.all([readCrashAck(input.userData, io), crashMeta(input.userData, io)])
  return decideCrashOffer({
    prevShutdown: input.prevShutdown,
    earlyDeath: input.earlyDeath,
    evidenceMtimeMs: meta.newestMs,
    ackAtMs,
    nowMs: input.nowMs
  })
}
