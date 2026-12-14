import type { PublicSettings } from '@shared/ipc'
import { isCloudOnlyProfile, resolveEnterpriseLiveProfile } from '@shared/enterprise-live-profile'
import { resolveSpeechSlot, speechSlotPatchForManaged } from '@shared/speech-slot'
import { Info } from 'lucide-react'
import { isWindows } from '../../lib/keys'
import { FieldHint } from '../../components/ui'
import { ManagedChip } from '../../ui/ManagedChip'
import { ctl } from '../../ui/ctl'

type SlotSettings = Pick<
  PublicSettings,
  'asrEngine' | 'brokerSpeech' | 'managedKeys' | 'enterpriseLive' | 'cloudSttProvider'
>

function localEngineOptionLabel(engine: PublicSettings['asrEngine']): string {
  switch (engine) {
    case 'cohere':
      return 'Local · Cohere Transcribe 2'
    case 'whisper':
      return 'Local · Whisper'
    case 'apple':
      return 'Local · Apple Speech'
    default:
      return 'Local · Parakeet Ultra'
  }
}

function speechSlotHint(windows: boolean): string {
  const device = windows ? 'this PC' : 'this Mac'
  return (
    `Local keeps audio on ${device} with your selected on-device engine. Cloud sends it to Nova-3 after you agree in the consent dialog. ` +
    'The key stays in the existing credential store and is never written into settings. If the network or sign-in ' +
    'fails, Listen continues on your on-device engine and keeps the audio already captured.'
  )
}

/** One control: Local (active on-device engine) or Cloud (Nova-3). Organization cloud-only profiles keep their own source. */
export function SpeechSlotControl({
  settings,
  patch
}: {
  settings: SlotSettings
  patch: (value: Partial<PublicSettings>) => void | Promise<unknown>
}): JSX.Element | null {
  if (isCloudOnlyProfile(resolveEnterpriseLiveProfile(settings.enterpriseLive))) return null
  const slot = resolveSpeechSlot(settings)
  const locked = settings.managedKeys.includes('brokerSpeech')
  const otherHosted =
    slot === 'local' &&
    settings.brokerSpeech.transport === 'broker-v1' &&
    settings.brokerSpeech.engine !== 'unconfigured' &&
    settings.brokerSpeech.engine !== 'deepgram-nova3'
  return (
    <div className="flex flex-col gap-1.5 px-1 py-1">
      <label className="flex items-center gap-2 text-[13px] text-[color:var(--cl-foreground)]">
        Transcription source
        <FieldHint text={speechSlotHint(isWindows)}>
          <Info size={12} className="shrink-0 text-[color:var(--cl-muted-foreground)]" />
        </FieldHint>
        <ManagedChip keys={settings.managedKeys} k="brokerSpeech" />
      </label>
      <select
        aria-label="Transcription source"
        className={'w-full ' + ctl}
        disabled={locked}
        value={otherHosted ? '' : slot}
        onChange={(event) => {
          const next = speechSlotPatchForManaged(event.target.value, settings.managedKeys)
          if (next) void patch(next)
        }}
      >
        {otherHosted ? (
          <option value="" disabled>
            Saved hosted route
          </option>
        ) : null}
        <option value="local">{localEngineOptionLabel(settings.asrEngine)}</option>
        <option value="cloud">Cloud · Nova-3</option>
      </select>
      {otherHosted ? (
        <p className="text-[11px] text-[color:var(--cl-muted-foreground)]">
          A different hosted route is saved. Choosing Cloud switches it to Nova-3.
        </p>
      ) : null}
      {slot === 'local' && settings.asrEngine !== 'parakeet' ? (
        <p className="text-[11px] text-[color:var(--cl-muted-foreground)]">
          A different on-device engine is selected below.
        </p>
      ) : null}
    </div>
  )
}
