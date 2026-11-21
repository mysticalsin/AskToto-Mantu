/**
 * Speaker identity actions behind the rename popover and the Speakers settings: rename a voice (in the live meeting or
 * in a saved one), remember it, suggestions from the invite, and the saved voices list. Everything the outside world
 * provides comes in through `SpeakerIdentityDeps`, so the sequence is testable on its own.
 *
 * Audit events carry counts only, never a name. Suggestions are returned to the window and never written anywhere.
 */
import { applyShownSpeakerRelabel, savedNotMeRelabel, savedThisIsMeRelabel } from '@shared/owner-line-relabel'
import { splitUnsureSuffix, remapTranscriptSpeakerNames } from '@shared/speaker-names'
import {
  validateSpeakerName,
  type SpeakerDeleteResult,
  type SpeakerNotMeRequest,
  type SpeakerOwnerResult,
  type SpeakerProfilesResult,
  type SpeakerRememberBlocked,
  type SpeakerRenameRequest,
  type SpeakerRenameResult,
  type SpeakerScope,
  type SpeakerSuggestions,
  type SpeakerThisIsMeRequest
} from '@shared/speaker-identity-ipc'
import type { TranscriptLine } from '@shared/transcript-line'
import type { SpeakerId } from '../../speaker-id-types'
import { ownerChangeRelabel } from '../../speaker-mic-owner'
import type { MeetingPrintsStore } from './meeting-prints'

export interface SpeakerIdentityDeps {
  /** True while speaker identification is on (applies the privacy policy on the way). */
  speakerEnabled(): boolean
  /** True while the user has opted in to saving voiceprints. */
  saveVoiceprints(): boolean
  /** The label the owner's own lines carry: the typed profile name, else "You". */
  ownerLabel(): string
  /** The speaker identifier, built on first use. */
  speakerId(): SpeakerId
  /** The speaker identifier only if it already exists. */
  existingSpeakerId(): SpeakerId | null
  safeMeetingBasename(file: string): string | null
  recallRead(file: string): Promise<{ ok: boolean; lines?: TranscriptLine[]; startedAt?: number }>
  /** Re-reads the saved lines inside the meeting's lane and writes what `transform` returns (null: write nothing). */
  updateTranscript(
    file: string,
    transform: (lines: TranscriptLine[]) => TranscriptLine[] | null
  ): Promise<{ ok: boolean; error?: string }>
  /** Queue the brain's extraction again after a saved transcript changed. Best effort. */
  afterTranscriptRewrite(file: string): Promise<unknown>
  prints: MeetingPrintsStore
  suggest(startedAt: number): Promise<SpeakerSuggestions>
  audit(event: 'speaker.renamed' | 'speaker.voice_deleted', data: Record<string, number>): void
}

export interface SpeakerIdentityService {
  rename(request: SpeakerRenameRequest): Promise<SpeakerRenameResult>
  thisIsMe(request: SpeakerThisIsMeRequest): Promise<SpeakerOwnerResult>
  notMe(request: SpeakerNotMeRequest): Promise<SpeakerOwnerResult>
  suggestions(scope: SpeakerScope): Promise<SpeakerSuggestions>
  profiles(): Promise<SpeakerProfilesResult>
  deleteProfile(name: string): Promise<SpeakerDeleteResult>
  forgetAll(): Promise<SpeakerDeleteResult>
}

const NO_SUGGESTIONS: SpeakerSuggestions = { source: 'none', names: [] }
const MIN_PRINT_EMBEDDINGS = 2

export function createSpeakerIdentityService(deps: SpeakerIdentityDeps): SpeakerIdentityService {
  const canRemember = (): boolean => deps.speakerEnabled() && deps.saveVoiceprints()

  /** A live meeting: the session names the voice; the window renames its own lines. */
  const renameLive = (startedAt: number, from: string, to: string, remember: boolean): SpeakerRenameResult => {
    const id = deps.speakerEnabled() ? deps.existingSpeakerId() : null
    if (!id) return { ok: false, reason: deps.speakerEnabled() ? 'unknown-speaker' : 'unavailable' }
    const outcome = id.renameSessionSpeaker(`live:${startedAt}`, from, to, remember)
    if (!outcome.ok) return { ok: false, reason: outcome.reason === 'invalid-name' ? 'invalid' : 'unknown-speaker' }
    deps.audit('speaker.renamed', { lines: 0, remembered: outcome.remembered ? 1 : 0 })
    const blocked: SpeakerRememberBlocked | undefined =
      outcome.reason === 'others-not-remembered' ? 'saving-off' : undefined
    return {
      ok: true,
      renamedLines: 0,
      remembered: outcome.remembered,
      ...(blocked ? { rememberBlocked: blocked } : {})
    }
  }

  /** The voice's prints from the saved meeting, enrolled under the new name when saving is on. */
  const rememberSaved = async (
    file: string,
    from: string,
    to: string
  ): Promise<{ remembered: boolean; blocked?: SpeakerRememberBlocked }> => {
    if (!canRemember()) return { remembered: false, blocked: 'saving-off' }
    const kept = (await deps.prints.get(file))?.filter((print) => print.label === from) ?? []
    const embeddings = kept.flatMap((print) => print.embeddings)
    if (embeddings.length === 0) return { remembered: false, blocked: 'no-voice-data' }
    if (embeddings.length < MIN_PRINT_EMBEDDINGS) return { remembered: false, blocked: 'need-more-speech' }
    if (!deps.speakerId().enrollFromPrints(to, embeddings)) return { remembered: false, blocked: 'no-voice-data' }
    await deps.prints.consume(file, from)
    return { remembered: true }
  }

  const renameSaved = async (
    scope: { file: string },
    from: string,
    to: string,
    remember: boolean
  ): Promise<SpeakerRenameResult> => {
    const file = deps.safeMeetingBasename(scope.file)
    if (!file) return { ok: false, reason: 'invalid' }
    let renamedLines = 0
    const written = await deps.updateTranscript(file, (lines) => {
      const owner = deps.ownerLabel()
      const renamed = lines.map((line) => {
        const shown = line.name?.trim() ?? ''
        if (line.speaker === 'you' && (!shown || shown === owner || shown === 'You')) return line
        return remapTranscriptSpeakerNames([line], { [from]: to })[0]
      })
      renamedLines = renamed.filter((line, index) => line !== lines[index]).length
      return renamedLines === 0 ? null : renamed
    })
    if (!written.ok) return { ok: false, reason: 'failed' }
    if (renamedLines === 0) return { ok: false, reason: 'unknown-speaker' }
    await deps.afterTranscriptRewrite(file).catch(() => undefined)
    const memory = remember ? await rememberSaved(file, from, to) : { remembered: false }
    // The stored voice data follows the name the transcript now carries, so a later rename of `to` still finds it.
    if (!memory.remembered) await deps.prints.relabel(file, from, to).catch(() => undefined)
    deps.audit('speaker.renamed', { lines: renamedLines, remembered: memory.remembered ? 1 : 0 })
    return {
      ok: true,
      renamedLines,
      remembered: memory.remembered,
      ...('blocked' in memory && memory.blocked ? { rememberBlocked: memory.blocked } : {})
    }
  }

  return {
    async rename(request) {
      const to = validateSpeakerName(request.to)
      const from = splitUnsureSuffix(request.from.trim()).name
      if (!to || !from) return { ok: false, reason: 'invalid' }
      try {
        return request.scope.kind === 'live'
          ? renameLive(request.scope.startedAt, from, to, request.remember)
          : await renameSaved(request.scope, from, to, request.remember)
      } catch {
        return { ok: false, reason: 'failed' }
      }
    },

    async thisIsMe(request) {
      if (!deps.speakerEnabled()) return { ok: false, reason: 'unavailable' }
      try {
        if (request.scope.kind === 'live') {
          const id = deps.existingSpeakerId()
          if (!id) return { ok: false, reason: 'unknown-speaker' }
          const outcome = id.markSessionOwner(`live:${request.scope.startedAt}`, request.label)
          if (!outcome.ok) return { ok: false, reason: 'unknown-speaker' }
          return { ok: true, relabel: ownerChangeRelabel(outcome.change, deps.ownerLabel()) }
        }
        const file = deps.safeMeetingBasename(request.scope.file)
        if (!file) return { ok: false, reason: 'invalid' }
        let relabel: Record<string, string> | null = null
        const written = await deps.updateTranscript(file, (lines) => {
          relabel = savedThisIsMeRelabel(lines, request.label, deps.ownerLabel())
          if (!relabel) return null
          const next = applyShownSpeakerRelabel(lines, relabel)
          return next === lines ? null : next
        })
        if (!relabel) return { ok: false, reason: 'unknown-speaker' }
        if (!written.ok) return { ok: false, reason: 'failed' }
        await deps.afterTranscriptRewrite(file).catch(() => undefined)
        return { ok: true, relabel }
      } catch {
        return { ok: false, reason: 'failed' }
      }
    },

    async notMe(request) {
      if (!deps.speakerEnabled()) return { ok: false, reason: 'unavailable' }
      try {
        if (request.scope.kind === 'live') {
          const id = deps.existingSpeakerId()
          if (!id) return { ok: false, reason: 'unknown-speaker' }
          const outcome = id.markSessionNotOwner(`live:${request.scope.startedAt}`)
          if (!outcome.ok) return { ok: false, reason: 'unknown-speaker' }
          return { ok: true, relabel: ownerChangeRelabel(outcome.change, deps.ownerLabel()) }
        }
        const file = deps.safeMeetingBasename(request.scope.file)
        if (!file) return { ok: false, reason: 'invalid' }
        let relabel: Record<string, string> | null = null
        const written = await deps.updateTranscript(file, (lines) => {
          relabel = savedNotMeRelabel(lines, deps.ownerLabel())
          if (!relabel) return null
          const next = applyShownSpeakerRelabel(lines, relabel)
          return next === lines ? null : next
        })
        if (!relabel) return { ok: false, reason: 'unknown-speaker' }
        if (!written.ok) return { ok: false, reason: 'failed' }
        await deps.afterTranscriptRewrite(file).catch(() => undefined)
        return { ok: true, relabel }
      } catch {
        return { ok: false, reason: 'failed' }
      }
    },

    async suggestions(scope) {
      try {
        if (scope.kind === 'live') return await deps.suggest(scope.startedAt)
        const file = deps.safeMeetingBasename(scope.file)
        const read = file ? await deps.recallRead(file) : null
        return read?.ok && read.startedAt ? await deps.suggest(read.startedAt) : NO_SUGGESTIONS
      } catch {
        return NO_SUGGESTIONS
      }
    },

    async profiles() {
      try {
        // Turning either switch off ends what was kept for a later rename.
        if (!canRemember()) await deps.prints.clear()
        return { ok: true, profiles: deps.speakerId().listProfiles() }
      } catch {
        return { ok: false, reason: 'unavailable' }
      }
    },

    async deleteProfile(name) {
      try {
        const removed = deps.speakerId().deleteProfile(name) ? 1 : 0
        if (removed) deps.audit('speaker.voice_deleted', { count: removed })
        return { ok: true, removed }
      } catch {
        return { ok: false, reason: 'failed' }
      }
    },

    async forgetAll() {
      try {
        const id = deps.speakerId()
        let removed = 0
        for (const profile of id.listProfiles()) if (id.deleteProfile(profile.name)) removed++
        id.deleteOwnProfile() // the user's own voiceprint is not listed but goes too; it is not counted as a saved voice
        await deps.prints.clear()
        deps.audit('speaker.voice_deleted', { count: removed })
        return { ok: true, removed }
      } catch {
        return { ok: false, reason: 'failed' }
      }
    }
  }
}
