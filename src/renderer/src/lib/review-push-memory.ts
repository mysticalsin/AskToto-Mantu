import { fnv1a } from '@shared/hash'
import { OWN_SECTION } from '@shared/own-sections'

/** Session memory of Review's CRM and "Book next steps" pushes; module scope so it outlives Review. */
/** The exact payload "Push to CRM" sends — deliberately thin (see the note on the push panel below). */
export type CrmPayload = { title: string; date: string; summary: string }
export type CrmPushPhase = 'idle' | 'sending' | 'sent' | 'error'
/** What a push is remembered by. The start time names the meeting, so a rename or another date format changes
 *  nothing; the summary is what makes a later push a different record. */
export type PushedRecord = { summary: string; startedAt?: number }

/** A text as it reads however it got here: a saved meeting keeps neither the blank ends nor CRLF, and reading it
 *  back takes the person's marked moments along with the summary. */
const asSaved = (text: string): string => text.replace(/\r\n?/g, '\n').replace(OWN_SECTION, '').trim()

// Session memory of the CRM pushes that already landed. `pushState` below is plain component state:
// leaving for History unmounts Review entirely, and re-opening a meeting resets it, so on its own an
// already-pushed meeting re-arms "Push to CRM" and a second Confirm push files a byte-identical duplicate
// record. Keyed on what was pushed rather than the meeting file, because savedPath is still null while a live
// meeting's autosave is retrying and a file key would miss a push made then. Module scope: it outlives Review.
const pushedCrmPayloads = new Set<string>()

/**
 * MQA-092 — the payload's fingerprint, and the single identity both memories agree on: this in-session
 * Set and the durable `crm_pushed` frontmatter marker main writes (recall.ts's setMeetingCrmPushed).
 * A hash rather than the payload itself because it has to survive into a YAML scalar; base-36 FNV-1a
 * because it already exists in shared/hash.ts and this is dedupe, not security. An edited recap hashes
 * differently and correctly re-arms the chip — that is a different record, not a duplicate.
 */
export function crmPushKey(p: PushedRecord, connectionId?: string): string {
  const record = [p.startedAt ?? 0, asSaved(p.summary)]
  const fields = connectionId ? [connectionId, ...record] : record
  return fnv1a(JSON.stringify(fields)).toString(36)
}

/** Remember a push the CRM accepted, so re-opening this meeting doesn't offer to send it again. */
export function markCrmPushed(p: PushedRecord, connectionId?: string): void {
  pushedCrmPayloads.add(crmPushKey(p, connectionId))
}

/** Seed the session memory from a meeting's durable marker, so a push made before the last relaunch is
 *  still known. Takes the raw fingerprint (not a payload) because that is what the frontmatter holds. */
export function seedCrmPushed(key: string | undefined): void {
  if (key) pushedCrmPayloads.add(key)
}

/** Whether THIS payload already reached the CRM — drives both the "Pushed to Polo Pre-Sales." line and
 *  the hiding of the "Push to CRM" chip, so neither depends on Review still being mounted. A changed
 *  recap is a different payload and re-arms the chip, which is correct: it is no longer the same record. */
export function crmPushDone(phase: CrmPushPhase, p: PushedRecord, connectionId?: string): boolean {
  if (phase === 'sent') return true
  if (connectionId && pushedCrmPayloads.has(crmPushKey(p, connectionId))) return true
  return pushedCrmPayloads.has(crmPushKey(p))
}

// ── ClickUp — one task per meeting recap (Q07, D4-6) ───────────────────────────────────────────────────
// Before this the ClickUp "sent" state lived in component state only, so leaving Review for History and coming
// back re-offered "Push to ClickUp" and a second Confirm created a duplicate task in the team's tracker. Same
// remedy as the CRM: module memory that outlives the component, seeded from a durable frontmatter marker.
const pushedClickupPayloads = new Set<string>()

/** The ClickUp payload's fingerprint — the identity the session Set and the `clickup_pushed` marker share. */
export function clickupPayloadKey(p: CrmPayload): string {
  return fnv1a(JSON.stringify(['clickup', p.title, p.summary])).toString(36)
}

/** Remember a ClickUp task that was created, so re-opening this meeting doesn't offer to create it again. */
export function markClickupPushed(p: CrmPayload): void {
  pushedClickupPayloads.add(clickupPayloadKey(p))
}

/** Seed the session memory from a meeting's durable `clickup_pushed` marker. */
export function seedClickupPushed(key: string | undefined): void {
  if (key) pushedClickupPayloads.add(key)
}

/** Whether THIS payload already became a ClickUp task. A changed recap is a different payload and re-arms. */
export function clickupPushDone(phase: CrmPushPhase, p: CrmPayload): boolean {
  return phase === 'sent' || pushedClickupPayloads.has(clickupPayloadKey(p))
}

// ── "Book next steps" — push recap action items to a connected task manager (Plane today) ──────────────
// One MCP task per (action item × connection) — see the design note on NextStepArgs below for the exact
// wire shape. Per-card push status; a card that already succeeded this session is remembered the same
// way pushedCrmPayloads remembers a CRM push, so leaving Review and coming back never re-arms it.
export type NextStepPhase = 'idle' | 'sending' | 'sent' | 'error'
/** The exact args a single "Book next steps" push sends. `containerId` (when the user filled in a target,
 *  e.g. a Plane project id) rides in as `project_id` — the one container-scoping key name the design this
 *  feature was built against calls out as known (unlike the due-date argument name, which is NOT sent
 *  structured — see dueDateText's own doc comment in shared/ipc.ts). */
export type NextStepArgs = { title: string; description: string; project_id?: string }
const pushedNextSteps = new Set<string>()
// The "From meeting:" line of a description names the meeting; the start time stands for it here.
const nextStepIdentity = (connectionId: string, args: NextStepArgs, startedAt?: number): string =>
  JSON.stringify([
    connectionId,
    args.title,
    asSaved(args.description.replace(/^From meeting: .*$/m, '')),
    args.project_id ?? '',
    startedAt ?? 0
  ])

/**
 * The durable fingerprint of one next-step push (Q07, D4-6), kept in the meeting's `next_steps_pushed` list. Two
 * differently salted 32-bit hashes, so a collision between two items in one meeting is out of reach, and short
 * enough (at most 14 characters) for the main-side `[a-z0-9]{1,32}` key contract.
 */
export function nextStepPushKey(connectionId: string, args: NextStepArgs, startedAt?: number): string {
  const identity = nextStepIdentity(connectionId, args, startedAt)
  return fnv1a(identity).toString(36) + fnv1a(`next-step:${identity}`).toString(36)
}
const nextStepKey = nextStepPushKey

/** Seed the session memory from a meeting's durable `next_steps_pushed` list. */
export function seedNextStepsPushed(keys: readonly string[] | undefined): void {
  for (const key of keys ?? []) pushedNextSteps.add(key)
}

/** Remember a next-step push that succeeded, so re-opening this meeting doesn't re-offer it. */
export function markNextStepPushed(connectionId: string, args: NextStepArgs, startedAt?: number): void {
  pushedNextSteps.add(nextStepKey(connectionId, args, startedAt))
}

/** Whether THIS (connectionId, args) pair already landed — mirrors crmPushDone above. */
export function nextStepPushed(
  phase: NextStepPhase,
  connectionId: string,
  args: NextStepArgs,
  startedAt?: number
): boolean {
  return phase === 'sent' || pushedNextSteps.has(nextStepKey(connectionId, args, startedAt))
}
