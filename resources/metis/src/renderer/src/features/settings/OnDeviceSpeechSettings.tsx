import type { PublicSettings } from '@shared/ipc'
import { settingsCopyPlatform } from '@shared/encryption-at-rest-copy'
import { Info } from 'lucide-react'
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

type SpeechSettings = Pick<PublicSettings, 'asrEngine' | 'asrQuality' | 'managedKeys'>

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
  const apple = appleSpeechOption(settingsCopyPlatform())
  return (
    <>
      <ActiveSpeechEngine engine={settings.asrEngine} />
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
      <div className="flex flex-col gap-1.5 px-1 py-1">
        <label className="flex items-center gap-2 text-[13px] text-[color:var(--cl-foreground)]">
          Transcription engine
          <FieldHint text="Métis installs the engine that fits this computer. Parakeet when it can keep up, Whisper on a smaller machine. Change it only for a language this engine does not cover.">
            <Info
              size={12}
              className="shrink-0 text-[color:var(--cl-muted-foreground)] hover:text-[color:var(--cl-foreground)]"
            />
          </FieldHint>
          <ManagedChip keys={settings.managedKeys} k="asrEngine" />
        </label>
        <select
          value={settings.asrEngine}
          onChange={(e) => patch({ asrEngine: e.target.value as 'parakeet' | 'whisper' | 'apple' })}
          disabled={settings.managedKeys.includes('asrEngine')}
          aria-label="Transcription engine"
          className={'w-full ' + ctl}
        >
          <option value="parakeet">{parakeetOptionLabel(speech.lean === true, speech.backup)}</option>
          <option value="whisper">Whisper · multilingual</option>
          <option value="apple" disabled={apple.disabled}>
            {apple.label}
          </option>
        </select>
      </div>
    </>
  )
}
