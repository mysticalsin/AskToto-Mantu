import { Plug } from 'lucide-react'
import type { PublicSettings } from '@shared/ipc'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { SPOTLIGHT_REF_ID, SPOTLIGHT_REF_LABEL, type CoachSourceStatus } from '@shared/live-coach/sources'
import { Section } from '../../ui/Section'
import { ToggleRow } from '../../ui/Toggle'
import { useSourceToggles } from './useSourceToggles'

const statusOf = (s: CoachSourceStatus): string => {
  const copy = LIVE_COACH_COPY.sources
  if (s.role === 'action') return copy.actionOnly
  if (!s.connected) return copy.notConnected
  return s.note === 'no-read-tool' ? copy.noReadTool : ''
}

/** The Spotlight Ref slot as it reads before any connection by that name exists. */
const EMPTY_SLOT: CoachSourceStatus = {
  id: SPOTLIGHT_REF_ID,
  label: SPOTLIGHT_REF_LABEL,
  role: 'read',
  slot: true,
  connected: false,
  allowed: false,
  note: 'not-connected'
}

/**
 * Every connection that exists, with the Spotlight Ref slot always first: an empty, loading or unreadable list still
 * shows the slot and never drops the switches of the connections that are known.
 */
export function withSpotlightSlot(sources: readonly CoachSourceStatus[] | null): CoachSourceStatus[] {
  const rows = sources ?? []
  return rows.some((s) => s.id === SPOTLIGHT_REF_ID) ? [...rows] : [EMPTY_SLOT, ...rows]
}

/**
 * Settings, Coach: which connections the coach may use. Every switch starts off. The coach reads from a connection you
 * switch on and suggests what to do; anything that would write waits until you confirm. The Spotlight Ref slot
 * is always listed, and says "Not connected yet" until a connection by that name is set up.
 */
export function CoachSourcesSection({
  sources,
  settings,
  patch,
  noAudio = false
}: {
  /** Null while main has not answered yet. */
  sources: readonly CoachSourceStatus[] | null
  settings: PublicSettings
  patch(p: Partial<PublicSettings>): void | Promise<unknown>
  /** True when this computer has no microphone and no speaker. Null until that list is read. */
  noAudio?: boolean | null
}): JSX.Element {
  const copy = LIVE_COACH_COPY.sources
  const managed = settings.managedKeys.includes('liveCoachSources')
  const { setSource, isOn } = useSourceToggles({ saved: settings.liveCoachSources })
  const offLine =
    noAudio == null
      ? 'Checking whether a microphone or speaker is connected.'
      : noAudio
        ? copy.coachOffNoAudio
        : copy.coachOff
  return (
    <Section
      title={copy.settingsTitle}
      desc={settings.liveCoach ? copy.settingsHelp : offLine}
      notice="consent"
      icon={Plug}
    >
      {settings.liveCoach && sources === null && (
        <p className="px-1 text-[12px] text-[color:var(--cl-muted-foreground)]">{copy.loading}</p>
      )}
      {settings.liveCoach && sources !== null && sources.every((s) => s.slot) && (
        <p className="px-1 text-[12px] text-[color:var(--cl-muted-foreground)]">{copy.none}</p>
      )}
      {settings.liveCoach && withSpotlightSlot(sources).map((s) => {
        const status = statusOf(s)
        const usable = s.role === 'action' ? s.connected : s.connected && s.note !== 'no-read-tool'
        return (
          <div key={s.id} data-coach-source={s.id} className="flex flex-col gap-0.5 pt-2">
            <span className="px-1 text-[13px] font-medium text-[color:var(--cl-foreground)]">{s.label}</span>
            {status && <p className="px-1 text-[12px] text-[color:var(--cl-muted-foreground)]">{status}</p>}
            <ToggleRow
              label={copy.switchLabel}
              ariaLabel={`${s.label}: ${copy.switchLabel}`}
              on={isOn(s.id)}
              onChange={(on) => setSource(s.id, on, (merged) => patch({ liveCoachSources: merged }))}
              disabled={!usable || settings.managedKeys.includes('liveCoachSources')}
              managedChip={managed}
            />
          </div>
        )
      })}
    </Section>
  )
}