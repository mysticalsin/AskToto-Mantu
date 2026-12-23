import type { PublicSettings } from '@shared/ipc'
import { Info } from 'lucide-react'
import { isWindows } from '../../lib/keys'
import { FieldHint } from '../../components/ui'
import { ManagedChip } from '../../ui/ManagedChip'
import { ctl } from '../../ui/ctl'
import { ActiveSpeechEngine } from './ActiveSpeechEngine'
import { WhisperQualityRow } from './WhisperQualityRow'
import { CoreAsrAssetsRow } from './CoreAsrAssetsRow'
import { OptionalComponentsSection, type OptionalComponentsBridge } from './OptionalComponentsSection'
import { SpeechBackupStatus, useSpeechBackup } from './SpeechBackupStatus'
import { appleSpeechOption, parakeetOptionLabel } from './speech-backup-copy'
import { SpeechPackSection, type SpeechPackBridge } from './SpeechPackSection'
import { SpeechModelCards } from './SpeechModelCards'
import { SpeechModelCatalog } from './SpeechModelCatalog'
import { CohereDeviceModelCard } from './CohereDeviceModelCard'
import { WhisperDeviceModelCard } from './WhisperDeviceModelCard'
import { VoxtralAudioModelCard } from './VoxtralAudioModelCard'

type SpeechSettings = Pick<PublicSettings, 'asrEngine' | 'asrQuality' | 'managedKeys'> &
  Partial<Pick<PublicSettings, 'localLlm'>>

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
      ) : speech.lean === false && settings.asrEngine !== 'cohere' ? (
        <SpeechPackSection bridge={bridge} selectedEngine={settings.asrEngine} />
      ) : null}
      <OptionalComponentsSection bridge={bridge} />
      <WhisperQualityRow bundled={bundled} settings={settings} patch={patch} />
      <WhisperDeviceModelCard engine={settings.asrEngine} />
      <CohereDeviceModelCard engine={settings.asrEngine} />
      <VoxtralAudioModelCard />
      <SpeechModelCards onUse={(asrEngine) => patch({ asrEngine })} />
      <div className="flex flex-col gap-1.5 px-1 py-1">
        <label className="flex items-center gap-2 text-[13px] text-[color:var(--cl-foreground)]">
          Transcription engine
          <FieldHint
            text={[
              'Parakeet is the default for live transcription on every device. It follows language',
              'changes mid-sentence and supports 25 European languages. Choose Whisper for a language',
              'Parakeet does not cover; a pinned language it lacks switches to Whisper automatically.',
              'Cohere Transcribe 2 supports 14 languages and auto-downloads for your device for live',
              'meetings, Speak to Text, and imports. Existing choices and organization policy are',
              'preserved. Apple Speech uses the macOS on-device recognizer for live meetings; imports',
              'use Whisper. Managed cloud profiles hide these on-device engines and use Cloudflare',
              'Nova-3 instead.'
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
          value={settings.asrEngine}
          onChange={(e) => patch({ asrEngine: e.target.value as 'parakeet' | 'whisper' | 'apple' | 'cohere' })}
          disabled={settings.managedKeys.includes('asrEngine')}
          aria-label="Transcription engine"
          className={'w-full ' + ctl}
        >
          <option value="parakeet">{parakeetOptionLabel(speech.lean === true, speech.backup)}</option>
          <option value="whisper">Whisper · multilingual</option>
          <option value="cohere">Cohere Transcribe 2 · 14 languages</option>
          <option value="apple" disabled={appleSpeechOption(isWindows).disabled}>
            {appleSpeechOption(isWindows).label}
          </option>
        </select>
      </div>
    </>
  )
}
