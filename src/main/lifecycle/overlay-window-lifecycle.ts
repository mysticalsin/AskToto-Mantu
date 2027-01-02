import type { BrowserWindow } from 'electron'
import { ORG_ALLOWS_NO_AI_NOTICE } from '@shared/ask-routing'
import type { Settings } from '@shared/ipc'
import { PROVIDERS, type ProviderDef, type ProviderId } from '@shared/providers'
import { refreshActiveMeetingAttendees } from '../features/speaker-attribution/meeting-attendees-context'
import { parakeetSpeakerEmbeddingDelegate } from '../parakeet'
import { setLeanSpeakerEmbeddingDelegate } from '../speaker-embedding-client'
import { voiceNamesAfterStop } from '../speaker-after-stop'
import { ocrFrames } from '../infra/process/ocr-frame-parent'
import { whenMeetingOver } from '../infra/scheduler/meeting-quiet'
import { ensureSpeakerEmbeddingModel } from '../speaker-model-ensure'
import { stopTeamsObjectionWatch } from '../teams-meeting-notice'

export const ACT1_SHELL_READY_SCRIPT = `(() => {
  try {
    if (document.documentElement.classList.contains('act1-first-paint')) return true
    const chrome = document.getElementById('act1-boot-chrome')
    const next = document.getElementById('act1-boot-next') || document.querySelector('button.onboard-cta')
    const word = document.getElementById('act1-boot-wordmark') || document.querySelector('.hero-wordmark')
    return !!(chrome || next || word)
  } catch {
    return false
  }
})()`

export function createAct1PaintPoller(input: {
  overlay: BrowserWindow
  script: string
  isCurrentOverlay: () => boolean
  isExclusiveRevealed: () => boolean
  revealExclusiveWhenPainted: () => void
}): () => void {
  const { overlay, script, isCurrentOverlay, isExclusiveRevealed, revealExclusiveWhenPainted } = input
  return () => {
    if (isExclusiveRevealed() || !isCurrentOverlay() || overlay.isDestroyed()) return
    revealExclusiveWhenPainted()
    void overlay.webContents.executeJavaScript(script, true).catch(() => {
      /* about:blank / destroyed */
    })
  }
}

export function createMeetingPhaseLifecycleCallbacks(deps: {
  noteMeetingListening: (listening: boolean) => void
  speakerIdProcessingEnabled: () => boolean
  getSpeakerId: () => { available: (owner: 'live') => Promise<unknown> }
  onTeamsMeetingStop: () => Promise<unknown>
}): {
  warmListenPath: () => void
  noteListeningStopped: () => void
} {
  const { noteMeetingListening, speakerIdProcessingEnabled, getSpeakerId, onTeamsMeetingStop } = deps
  // At start, not at the first meeting: in the small installer an import needs it too.
  setLeanSpeakerEmbeddingDelegate(parakeetSpeakerEmbeddingDelegate)

  return {
    warmListenPath: () => {
      try {
        noteMeetingListening(true)
        // Lowest tier: the screen reader's program leaves the memory now. With speech on this PC nothing reads the screen
        // by itself until Stop; a question about the screen, or a meeting with cloud speech, starts the program again.
        if (voiceNamesAfterStop()) ocrFrames().rest()
        void refreshActiveMeetingAttendees({ force: true }).catch(() => undefined)
        if (speakerIdProcessingEnabled()) {
          // Lowest tier: nothing is fetched or loaded beside speech; the pass after Stop loads the model.
          if (voiceNamesAfterStop())
            void whenMeetingOver()
              .then(() => ensureSpeakerEmbeddingModel())
              .catch(() => undefined)
          else
            void ensureSpeakerEmbeddingModel()
              .then(() => getSpeakerId().available('live'))
              .catch(() => undefined)
        }
      } catch {
        /* Listen stays up when speaker warmup cannot start */
      }
    },
    noteListeningStopped: () => {
      noteMeetingListening(false)
      stopTeamsObjectionWatch()
      void onTeamsMeetingStop()
    }
  }
}

export function formatApprovedProviderBlockedMessage(input: {
  provider: ProviderId
  def: ProviderDef
  allowed: string[]
  cliConnected: Settings['cliConnected']
  getApiKey: (provider: ProviderId) => string
}): string {
  const { provider, def, allowed, cliConnected, getApiKey } = input
  if (!allowed.length) return ORG_ALLOWS_NO_AI_NOTICE
  const approvedCandidates = allowed
    .filter((p) => p !== provider)
    .map((p) => ({ id: p as ProviderId, def: PROVIDERS[p as ProviderId] as ProviderDef | undefined }))
    .filter((c): c is { id: ProviderId; def: ProviderDef } => !!c.def)
  const readyApproved = approvedCandidates.find((c) =>
    c.def.kind === 'cli' ? !!cliConnected[c.id] : getApiKey(c.id).length > 0
  )
  const approvedLabel = (readyApproved ?? approvedCandidates[0])?.def.label
  return approvedLabel
    ? `${def.label} is not on your organization's approved provider list. Switch to ${approvedLabel} in Settings.`
    : `${def.label} is not on your organization's approved provider list.`
}
