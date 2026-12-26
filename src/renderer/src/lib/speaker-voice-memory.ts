/**
 * One meeting's voice-to-name map. A user click locks that voice.
 * A later automatic name cannot replace the click.
 * Speaker A, Speaker B, and the rest are the current face of a cluster until a real name arrives.
 */
import { acceptSpeakerCorrection, anonymousSpeakerLabel, isAnonymousSpeakerName } from '@shared/speaker-screen-names'
import { isSessionSpeakerLabel } from '@shared/speaker-names'

type Rewrite = (from: string, to: string, byUser: boolean) => void

let rewrite: Rewrite | null = null
const map = new Map<string, string>()
const userLocked = new Set<string>()
const faceOf = new Map<string, string>()
const ownerOf = new Map<string, string>()
let liveMeetingAttendees: string[] = []

export function setLiveMeetingAttendees(names: readonly string[]): void {
  const next: string[] = []
  const seen = new Set<string>()
  for (const raw of names) {
    const trimmed = typeof raw === 'string' ? raw.trim() : ''
    if (!trimmed || isAnonymousSpeakerName(trimmed)) continue
    const key = trimmed.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    next.push(trimmed)
  }
  liveMeetingAttendees = next
}

export function getLiveMeetingAttendees(): readonly string[] {
  return liveMeetingAttendees
}

export function getUserLockedVoices(): ReadonlySet<string> {
  return userLocked
}

function notifyMainSpeakerCorrection(cluster: string, name: string): void {
  const win = (
    globalThis as unknown as {
      window?: { toto?: { correctSpeakerName?: (c: string, n: string) => Promise<boolean> } }
    }
  ).window
  const fn = win?.toto?.correctSpeakerName
  if (typeof fn === 'function') void fn(cluster, name).catch(() => undefined)
}

export function bindVoiceRewrite(apply: Rewrite): void {
  rewrite = apply
}

export function resetVoiceMemory(): void {
  map.clear()
  userLocked.clear()
  faceOf.clear()
  ownerOf.clear()
}

export function mappedVoice(name: string | undefined): string | undefined {
  if (!name) return name
  const seen = new Set<string>()
  let current = name.trim()
  while (map.has(current) && !seen.has(current)) {
    seen.add(current)
    const next = map.get(current)
    if (!next || next === current) break
    current = next
  }
  return current === name.trim() ? name : current
}

function isLetterFace(name: string): boolean {
  return /^Speaker [A-Z]$/i.test(name.trim())
}

function clusterIndex(cluster: string): number | null {
  const match = /^Speaker (\d+)$/i.exec(cluster.trim())
  if (!match?.[1]) return null
  const n = Number(match[1])
  if (!Number.isInteger(n) || n < 1) return null
  return n - 1
}

function letterIndex(label: string): number | null {
  const match = /^Speaker ([A-Z])$/i.exec(label.trim())
  if (!match?.[1]) return null
  return match[1].toUpperCase().charCodeAt(0) - 65
}

function rememberFace(cluster: string, face: string): void {
  if (userLocked.has(cluster) || userLocked.has(face)) return
  // A voice keeps the letter it first showed for the whole meeting.
  if (faceOf.has(cluster)) return
  // A letter belongs to the voice that first showed it for the whole meeting.
  const owner = ownerOf.get(face)
  if (owner && owner !== cluster) return
  faceOf.set(cluster, face)
  ownerOf.set(face, cluster)
}

/** Letter shown for this cluster. A recorded face wins. With none, Speaker 1 is Speaker A. */
function faceFor(cluster: string): string | null {
  const recorded = faceOf.get(cluster)
  if (recorded) return recorded
  const index = clusterIndex(cluster)
  if (index === null || index > 25) return null
  const letter = anonymousSpeakerLabel(index)
  const owner = ownerOf.get(letter)
  if (owner && owner !== cluster) return null
  return letter
}

/** Cluster that currently shows this letter. A recorded owner wins over the A=1 order. */
function clusterForFace(face: string): string | null {
  const letter = face.trim()
  if (!isLetterFace(letter)) return null
  const owner = ownerOf.get(letter)
  if (owner) return owner
  const index = letterIndex(letter)
  if (index === null) return null
  const cluster = `Speaker ${index + 1}`
  const recorded = faceOf.get(cluster)
  if (recorded && recorded.toLowerCase() !== letter.toLowerCase()) return null
  return cluster
}

function lockedVisible(cluster: string, face: string | null): string | undefined {
  if (userLocked.has(cluster)) return mappedVoice(cluster)
  if (face && userLocked.has(face)) return mappedVoice(face)
  return undefined
}

function holdAutomaticName(visible: string, locked: string): void {
  if (!locked || locked === visible || isAnonymousSpeakerName(locked)) return
  map.set(visible, locked)
}

/** Remember an automatic name for a session label. A locked voice stays as the user left it. */
export function rememberVoice(cluster: string, visible: string): void {
  const from = cluster.trim()
  const to = visible.trim()
  if (!from || !to || from === to) return
  if (!isSessionSpeakerLabel(from)) return
  if (isLetterFace(to)) {
    rememberFace(from, to)
    return
  }
  if (isAnonymousSpeakerName(to)) return
  const face = faceFor(from)
  const locked = lockedVisible(from, face)
  if (locked) {
    holdAutomaticName(to, locked)
    return
  }
  map.set(from, to)
  if (face && face !== to) {
    if (!faceOf.has(from)) rememberFace(from, face)
    map.set(face, to)
  }
  const target = mappedVoice(from) ?? to
  if (!rewrite || target === from) return
  rewrite(from, target, false)
  if (face && face !== from && face !== target) rewrite(face, target, false)
}

export function rememberFeedVoice(res: { name?: string; cluster?: string } | null | undefined): void {
  if (!res?.cluster || !res.name) return
  rememberVoice(res.cluster, res.name)
}

/**
 * One click. False when no live transcript is bound, or the clicked name is chrome.
 * A click on Speaker A locks that cluster. Every earlier label of the voice takes the name.
 */
export function requestSpeakerCorrection(fromLabel: string, name: string): boolean {
  if (!rewrite) return false
  const from = fromLabel.trim()
  const to = acceptSpeakerCorrection(name)
  if (!from || !to || from.toLowerCase() === to.toLowerCase()) return false
  const roots = new Set<string>([from])
  const cluster = clusterForFace(from)
  if (cluster) roots.add(cluster)
  for (const key of map.keys()) {
    if (mappedVoice(key) === from) roots.add(key)
  }
  for (const root of roots) {
    map.set(root, to)
    userLocked.add(root)
    rewrite(root, to, true)
    if (isSessionSpeakerLabel(root)) notifyMainSpeakerCorrection(root, to)
  }
  return true
}
