import { useState } from 'react'
import type { PublicSettings } from '@shared/ipc'
import type { SpeechModelCard } from '@shared/speech-model-cards'
import { resolveSpeechSlot } from '@shared/speech-slot'
import { TINYASR_LANGUAGES } from '@shared/tinyasr-packs'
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
import { VoxtralAudioModelCard } from './VoxtralAudioModelCard'
import { useSpeechTierState } from './speech-tier-store'

type SpeechSettings = Pick<PublicSettings, 'asrEngine' | 'asrQuality' | 'managedKeys'> &
  Partial<Pick<PublicSettings, 'asrLanguage' | 'brokerSpeech' | 'enterpriseLive' | 'cloudSttProvider'>>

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
  // The same verdict as the Cohere card above: a model that cannot run here cannot be chosen in the list either.
  const cohereCannotRun = useSpeechTierState()?.cohere?.available === false
  const [models, setModels] = useState<readonly SpeechModelCard[]>([])
  // Main's answer: a package of any kind can be without Parakeet.
  const parakeetReady = models.some(
    (model) => model.id === 'parakeet-v3' && ['in-use', 'selected', 'ready', 'included'].includes(model.state)
  )
  return (
    <>
      <ActiveSpeechEngine settings={settings} />
      <SpeechModelCatalog settings={settings} patch={patch} models={models} parakeetReady={parakeetReady} />
      <CoreAsrAssetsRow backup={speech.backup} />
      {/* A lean package has no reviewed install: it downloads an on-device backup by itself and reports its real state. */}
      {speech.lean === true ? (
        <SpeechBackupStatus
          bridge={bridge}
          backup={speech.backup}
          parakeet={speech.parakeet}
          refresh={speech.refresh}
        />
      ) : speech.lean === false && settings.asrEngine !== 'cohere' && settings.asrEngine !== 'tinyasr' ? (
        <SpeechPackSection bridge={bridge} selectedEngine={settings.asrEngine} />
      ) : null}
      <OptionalComponentsSection bridge={bridge} />
      <WhisperQualityRow bundled={bundled} settings={settings} patch={patch} />
      <VoxtralAudioModelCard />
      <SpeechModelCards
        onUse={(asrEngine) => patch({ asrEngine })}
        onCards={setModels}
        choice={[settings.asrEngine, settings.asrLanguage, resolveSpeechSlot(settings)].join()}
      />
      <div className="flex flex-col gap-1.5 px-1 py-1">
        <label className="flex items-center gap-2 text-[13px] text-[color:var(--cl-foreground)]">
          Transcription engine
          <FieldHint
            text={[
              'Métis picks the speech model for this computer: Parakeet from 6 cores and 16 GB, Cohere Transcribe 2',
              'from 4 cores and 8 GB for English or French, TinyASR on a smaller computer set to English or French',
              '(measured better there than Whisper Base), otherwise Whisper. You can choose another. Parakeet',
              'follows language changes mid-sentence and supports 25 European languages; a pinned language it lacks',
              'switches to Whisper automatically. Cohere Transcribe 2 supports 14 languages and downloads when it is',
              'chosen, for live meetings, Speak to Text, and imports. For a language TinyASR does not know, Whisper',
              'does the meeting. A choice already made, and organization policy,',
              'are kept. Apple Speech uses',
              'the macOS on-device recognizer for live meetings; imports use Whisper. Managed cloud profiles hide',
              'these on-device engines and use Cloudflare Nova-3 instead.'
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
          onChange={(e) => patch({ asrEngine: e.target.value as PublicSettings['asrEngine'] })}
          disabled={settings.managedKeys.includes('asrEngine')}
          aria-label="Transcription engine"
          className={'w-full ' + ctl}
        >
          <option value="parakeet">{parakeetOptionLabel(speech.lean === true, speech.backup)}</option>
          <option value="whisper">Whisper · multilingual</option>
          <option value="cohere" disabled={cohereCannotRun}>
            Cohere Transcribe 2 · {cohereCannotRun ? 'not available on this computer' : '14 languages'}
          </option>
          <option value="tinyasr">TinyASR · {TINYASR_LANGUAGES.length} languages</option>
          <option value="apple" disabled={appleSpeechOption(isWindows).disabled}>
            {appleSpeechOption(isWindows).label}
          </option>
        </select>
      </div>
    </>
  )
}
