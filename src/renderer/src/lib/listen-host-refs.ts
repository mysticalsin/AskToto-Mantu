import { resolveNova3LanguageQuery, type Nova3LanguageQuery } from '@shared/cloud-stt-language'
import type { CloudSpeechController } from './cloud-speech-controller'
import type { CloudSpeechConsentAcknowledgement } from './cloud-speech-listen'
import type { BrokerRetainedCapture } from './listen-audio-channels'
import type { BrokerStartInput } from './listen-api-types'
import type { EmbedRingBuffer } from './listen-queue-policy'
import type { StopDrainCallback, StopDrainOperation } from './listen-stop-drain'

type Speaker = 'them' | 'you'
type LiveAudioWindow = { audio: Float32Array; speaker: Speaker; partial?: boolean; startedAt?: number }
type Ref<T> = { current: T }

const ref = <T>(current: T): Ref<T> => ({ current })

export interface ListenFactoryRefs {
  workerRef: Ref<Worker | null>
  loadedQualityRef: Ref<'best' | 'fast' | null>
  asrLanguageRef: Ref<string>
  cloudSttNovaLangRef: Ref<Nova3LanguageQuery>
  cloudSttUnsubRef: Ref<(() => void) | null>
  cloudSttPushesRef: Ref<Map<number, Set<Promise<void>>>>
  cloudSttFinalizingRef: Ref<boolean>
  brokerConsentRef: Ref<CloudSpeechConsentAcknowledgement | null>
  brokerRetainedStreamsRef: Ref<Partial<Record<Speaker, BrokerRetainedCapture>>>
  brokerPausedCompleteRef: Ref<boolean>
  brokerPausePromiseRef: Ref<Promise<void> | null>
  brokerResumeAfterPauseRef: Ref<boolean>
  cloudSpeechControllerRef: Ref<CloudSpeechController | null>
  cloudSegmentLinesRef: Ref<Map<string, number>>
  brokerStopCallbacksRef: Ref<StopDrainCallback[]>
  startBrokerSessionRef: Ref<((input: BrokerStartInput) => Promise<boolean>) | null>
  resumeBrokerSessionRef: Ref<(() => Promise<void>) | null>
  captureMonotonicStartRef: Ref<number>
  workerIdleTimer: Ref<ReturnType<typeof setTimeout> | null>
  drainTimerRef: Ref<ReturnType<typeof setTimeout> | null>
  stopDrainRef: Ref<StopDrainOperation | null>
  nextStopRequestRef: Ref<number>
  queue: Ref<LiveAudioWindow[]>
  busy: Ref<boolean>
  loadFailedRef: Ref<boolean>
  decodeNoteRef: Ref<string | null>
  parakeetFailures: Ref<number>
  parakeetEmptyRunRef: Ref<number>
  provisionalRef: Ref<{ t: number; speaker: Speaker } | null>
  pendingWhisperEmbedRef: Ref<Float32Array | null>
  pendingWhisperEpochRef: Ref<number>
  pendingWhisperStartedAtRef: Ref<number | undefined>
  lastThemEmbedRef: Ref<{ ring: EmbedRingBuffer; startedAt?: number; epoch: number } | null>
  themRunRef: Ref<string>
  repeatRunRef: Ref<{ key: string; speaker: string; count: number }>
  probePinnedRef: Ref<boolean>
  pinnedLangRef: Ref<string | null>
  probeWindowCountRef: Ref<number>
  probeSwitchRunRef: Ref<{ lang: string; count: number } | null>
}

/** Mutable ref bag owned by one useListen instance and shared across the five listen factories. */
export function createListenFactoryRefs(): ListenFactoryRefs {
  return {
    workerRef: ref<Worker | null>(null),
    loadedQualityRef: ref<'best' | 'fast' | null>(null),
    asrLanguageRef: ref('auto'),
    cloudSttNovaLangRef: ref(resolveNova3LanguageQuery('auto')),
    cloudSttUnsubRef: ref<(() => void) | null>(null),
    cloudSttPushesRef: ref(new Map<number, Set<Promise<void>>>()),
    cloudSttFinalizingRef: ref(false),
    brokerConsentRef: ref<CloudSpeechConsentAcknowledgement | null>(null),
    brokerRetainedStreamsRef: ref<Partial<Record<Speaker, BrokerRetainedCapture>>>({}),
    brokerPausedCompleteRef: ref(false),
    brokerPausePromiseRef: ref<Promise<void> | null>(null),
    brokerResumeAfterPauseRef: ref(false),
    cloudSpeechControllerRef: ref<CloudSpeechController | null>(null),
    cloudSegmentLinesRef: ref(new Map<string, number>()),
    brokerStopCallbacksRef: ref<StopDrainCallback[]>([]),
    startBrokerSessionRef: ref<((input: BrokerStartInput) => Promise<boolean>) | null>(null),
    resumeBrokerSessionRef: ref<(() => Promise<void>) | null>(null),
    captureMonotonicStartRef: ref(0),
    workerIdleTimer: ref<ReturnType<typeof setTimeout> | null>(null),
    drainTimerRef: ref<ReturnType<typeof setTimeout> | null>(null),
    stopDrainRef: ref<StopDrainOperation | null>(null),
    nextStopRequestRef: ref(1),
    queue: ref<LiveAudioWindow[]>([]),
    busy: ref(false),
    loadFailedRef: ref(false),
    decodeNoteRef: ref<string | null>(null),
    parakeetFailures: ref(0),
    parakeetEmptyRunRef: ref(0),
    provisionalRef: ref<{ t: number; speaker: Speaker } | null>(null),
    pendingWhisperEmbedRef: ref<Float32Array | null>(null),
    pendingWhisperEpochRef: ref(0),
    pendingWhisperStartedAtRef: ref<number | undefined>(undefined),
    lastThemEmbedRef: ref<{ ring: EmbedRingBuffer; startedAt?: number; epoch: number } | null>(null),
    themRunRef: ref(''),
    repeatRunRef: ref({ key: '', speaker: '', count: 0 }),
    probePinnedRef: ref(false),
    pinnedLangRef: ref<string | null>(null),
    probeWindowCountRef: ref(0),
    probeSwitchRunRef: ref<{ lang: string; count: number } | null>(null)
  }
}
