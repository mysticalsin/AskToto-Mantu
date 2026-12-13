import { COHERE_TRANSCRIBE_MODEL_ID } from '@shared/cohere-transcribe'
import type { PublicSettings } from '@shared/ipc'
import { Info } from 'lucide-react'
import { isWindows } from '../../lib/keys'
import { FieldHint } from '../../components/ui'
import { ManagedChip } from '../../ui/ManagedChip'
import { ctl } from '../../ui/ctl'
import { ActiveSpeechEngine } from './ActiveSpeechEngine'
import { WhisperQualityRow } from './AiSection'
import { CoreAsrAssetsRow } from './CoreAsrAssetsRow'
import { OptionalComponentsSection, type OptionalComponentsBridge } from './OptionalComponentsSection'
import { SpeechBackupStatus, useSpeechBackup } from './SpeechBackupStatus'
import { appleSpeechOption, parakeetOptionLabel } from './speech-backup-copy'
import { SpeechPackSection, type SpeechPackBridge } from './SpeechPackSection'
import { SpeechModelCatalog } from './SpeechModelCatalog'
import { CohereTranscribeModelCard } from './CohereTranscribeModelCard'
import { WhisperDeviceModelCard } from './WhisperDeviceModelCard'
import { VoxtralAudioModelCard } from './VoxtralAudioModelCard'

type SpeechSettings = Pick<PublicSettings, 'asrEngine' | 'asrQuality' | 'managedKeys'> &
  Partial<Pick<PublicSettings, 'localLlm' | 'asrLocalModel'>>

/** The full set of local-engine controls, hidden by an organization cloud-only profile. */
export function OnDeviceSpeechSettings({
  settings,
  patch,
  bridge,
  bundled
}: {
  settings: SpeechSettings
  patch: (p: Partial<PublicSettings>) => void
  bridge: SpeechPackBridge & OptionalComponentsBridge
  bundled: boolean
}): JSX.Element {
  const speech = useSpeechBackup(bridge)
  return (
    <>
      <ActiveSpeechEngine engine={settings.asrEngine} />
      <SpeechModelCatalog settings={settings} patch={patch} />
      <CoreAsrAssetsRow backup={speech.backup} />
      {/* A lean package has no reviewed install: it downloads an on-device backup by itself and reports its real state. */}
      {speech.lean === true ? (
        <SpeechBackupStatus
          bridge={bridge}
          backup={speech.backup}
          parakeet={speech.parakeet}
          refresh={speech.refresh}
        />
      ) : speech.lean === false ? (
        <SpeechPackSection bridge={bridge} selectedEngine={settings.asrEngine} />
      ) : null}
      <OptionalComponentsSection bridge={bridge} />
      <WhisperQualityRow bundled={bundled} settings={settings} patch={patch} />
      <CohereTranscribeModelCard
        selected={settings.asrEngine === 'whisper' && settings.asrLocalModel === COHERE_TRANSCRIBE_MODEL_ID}
      />
      <WhisperDeviceModelCard engine={settings.asrEngine} asrLocalModel={settings.asrLocalModel} />
      <VoxtralAudioModelCard />
      <div className="flex flex-col gap-1.5 px-1 py-1">
        <label className="flex items-center gap-2 text-[13px] text-[color:var(--cl-foreground)]">
          Transcription engine
          <FieldHint
            text={[
              'Parakeet is the default for live transcription on every device. Cohere Transcribe 2 Nano',
              'is a compact 518 MB model covering 14 languages with fast punctuation. Choose Whisper for a',
              'language Parakeet or Cohere does not cover. Existing choices and organization policy are',
              'preserved. Apple Speech uses the macOS on-device recognizer for live meetings; imports use',
              'Whisper or Cohere. Managed cloud profiles hide these on-device engines and use Cloudflare Nova-3 instead.'
            ].join(' ')}
          >
            <Info
              size={12}
              className="shrink-0 text-[color:var(--cl-muted-foreground)] hover:text-[color:var(--cl-foreground)]"
            />
          </FieldHint>
          <ManagedChip keys={settings.managedKeys} k="asrEngine" />
        </label>
        <select
          value={
            settings.asrEngine === 'whisper' && settings.asrLocalModel === COHERE_TRANSCRIBE_MODEL_ID
              ? COHERE_TRANSCRIBE_MODEL_ID
              : settings.asrEngine
          }
          onChange={(e) => {
            const val = e.target.value
            if (val === COHERE_TRANSCRIBE_MODEL_ID) {
              patch({ asrEngine: 'whisper', asrLocalModel: COHERE_TRANSCRIBE_MODEL_ID })
            } else {
              patch({ asrEngine: val as 'parakeet' | 'whisper' | 'apple', asrLocalModel: 'default' })
            }
          }}
          disabled={settings.managedKeys.includes('asrEngine')}
          aria-label="Transcription engine"
          className={'w-full ' + ctl}
        >
          <option value="parakeet">{parakeetOptionLabel(speech.lean === true, speech.backup)}</option>
          <option value={COHERE_TRANSCRIBE_MODEL_ID}>Cohere Transcribe 2 Nano · 14 languages · 518 MB</option>
          <option value="whisper">Whisper · multilingual</option>
          <option value="apple" disabled={appleSpeechOption(isWindows).disabled}>
            {appleSpeechOption(isWindows).label}
          </option>
        </select>
      </div>
    </>
  )
}
