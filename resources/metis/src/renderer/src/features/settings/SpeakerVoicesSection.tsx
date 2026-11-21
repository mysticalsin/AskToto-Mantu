import { useCallback, useEffect, useState } from 'react'
import { Cpu } from 'lucide-react'
import type { PublicSettings } from '@shared/ipc'
import type { SpeakerProfileRow } from '@shared/speaker-identity-ipc'
import { SPEAKER_COPY } from '../../components/speaker/speaker-copy'
import { TextButton } from '../../components/ui'
import { Section } from '../../ui/Section'
import { ToggleRow } from '../../ui/Toggle'

type Voices = { kind: 'loading' } | { kind: 'ready'; profiles: SpeakerProfileRow[] } | { kind: 'unavailable' }
/** What the user is being asked to confirm: deleting one voice by name, or all of them. */
export type VoiceConfirm = { kind: 'one'; name: string } | { kind: 'all' } | null

/** Speaker identification and the voices Métis saved on this computer. The two switches are the ones that lived in the
 *  AI settings card; they write the same keys as before. */
export function SpeakerVoicesSection({
  settings,
  patch
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => void
}): JSX.Element {
  const [voices, setVoices] = useState<Voices>({ kind: 'loading' })
  const [confirm, setConfirm] = useState<VoiceConfirm>(null)

  const load = useCallback(async (): Promise<void> => {
    try {
      const result = await window.toto.getSpeakerProfiles()
      setVoices(result.ok ? { kind: 'ready', profiles: result.profiles } : { kind: 'unavailable' })
    } catch {
      setVoices({ kind: 'unavailable' })
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const finish = async (run: () => Promise<{ ok: boolean }>): Promise<void> => {
    setConfirm(null)
    try {
      await run()
    } catch {
      // the list below shows what is really left
    }
    await load()
  }

  return (
    <Section title={SPEAKER_COPY.settingsTitle} icon={Cpu}>
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-0.5">
          <ToggleRow
            disabled={settings.managedKeys.includes('speakerId')}
            label="Speaker identification (beta)"
            desc="Label who's speaking in meetings using on-device voice recognition. Voice data never leaves this device."
            on={settings.speakerId.enabled}
            onChange={(v) => patch({ speakerId: { ...settings.speakerId, enabled: v } })}
          />
          {settings.speakerId.enabled && (
            <ToggleRow
              disabled={settings.managedKeys.includes('speakerId')}
              label="Save voiceprints"
              desc="Automatically save the voices of other people you meet, and your own voice, on this device so Métis can name them in later meetings. Voiceprints are encrypted and stay on this device. Voices saved earlier are kept and still used."
              on={settings.speakerId.saveVoiceprints}
              onChange={(v) => patch({ speakerId: { ...settings.speakerId, saveVoiceprints: v } })}
            />
          )}
        </div>
        <SpeakerVoicesList
          voices={voices}
          confirm={confirm}
          onAskDelete={(name) => setConfirm({ kind: 'one', name })}
          onAskForgetAll={() => setConfirm({ kind: 'all' })}
          onCancel={() => setConfirm(null)}
          onDelete={(name) => void finish(() => window.toto.deleteSpeakerProfile(name))}
          onForgetAll={() => void finish(() => window.toto.forgetAllSpeakerProfiles())}
        />
      </div>
    </Section>
  )
}

/** The saved voices list: one row per voice with a confirmed delete, a confirmed "forget all", and honest empty states. */
export function SpeakerVoicesList({
  voices,
  confirm,
  onAskDelete,
  onAskForgetAll,
  onCancel,
  onDelete,
  onForgetAll
}: {
  voices: Voices
  confirm: VoiceConfirm
  onAskDelete: (name: string) => void
  onAskForgetAll: () => void
  onCancel: () => void
  onDelete: (name: string) => void
  onForgetAll: () => void
}): JSX.Element {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="text-[12px] font-semibold text-[color:var(--cl-foreground)]">{SPEAKER_COPY.voicesTitle}</div>
      {voices.kind === 'loading' && (
        <div className="text-[12px] text-[color:var(--cl-muted-foreground)]">{SPEAKER_COPY.voicesLoading}</div>
      )}
      {voices.kind === 'unavailable' && (
        <div className="text-[12px] text-[color:var(--cl-muted-foreground)]">{SPEAKER_COPY.voicesUnavailable}</div>
      )}
      {voices.kind === 'ready' && voices.profiles.length === 0 && (
        <div className="text-[12px] text-[color:var(--cl-muted-foreground)]">{SPEAKER_COPY.emptyVoices}</div>
      )}
      {voices.kind === 'ready' && voices.profiles.length > 0 && (
        <>
          <ul className="flex flex-col">
            {voices.profiles.map((profile) => {
              const asking = confirm?.kind === 'one' && confirm.name === profile.name
              return (
                <li key={profile.name} className="flex items-center justify-between gap-2 py-1 text-[13px]">
                  <span className="min-w-0 truncate text-[color:var(--cl-foreground)]">
                    {profile.name}
                    <span className="ml-2 text-[11px] text-[color:var(--cl-muted-foreground)]">
                      {SPEAKER_COPY.samples(profile.samples)}
                    </span>
                  </span>
                  {asking ? (
                    <span className="flex shrink-0 items-center gap-1 text-[11px] text-[color:var(--cl-muted-foreground)]">
                      {SPEAKER_COPY.deleteConfirm}
                      <TextButton onClick={() => onDelete(profile.name)}>{SPEAKER_COPY.deleteConfirmYes}</TextButton>
                      <TextButton onClick={onCancel}>{SPEAKER_COPY.cancel}</TextButton>
                    </span>
                  ) : (
                    <TextButton onClick={() => onAskDelete(profile.name)} ariaLabel={`Delete ${profile.name}`}>
                      {SPEAKER_COPY.deleteRow}
                    </TextButton>
                  )}
                </li>
              )
            })}
          </ul>
          {confirm?.kind === 'all' ? (
            <div className="flex items-center gap-1 text-[11px] text-[color:var(--cl-muted-foreground)]">
              {SPEAKER_COPY.forgetAllConfirm}
              <TextButton onClick={onForgetAll}>{SPEAKER_COPY.forgetAllConfirmYes}</TextButton>
              <TextButton onClick={onCancel}>{SPEAKER_COPY.cancel}</TextButton>
            </div>
          ) : (
            <div>
              <TextButton onClick={onAskForgetAll}>{SPEAKER_COPY.forgetAll}</TextButton>
            </div>
          )}
        </>
      )}
    </div>
  )
}
