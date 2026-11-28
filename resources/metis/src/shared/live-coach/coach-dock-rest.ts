import { LIVE_COACH_COPY } from './copy'
import { COACH_INTENSITIES, type CoachIntensity } from './types'

/** The Coach tab choices the right-edge dock is allowed to show. */
export interface CoachDockSettings {
  liveCoach: boolean
  intensity: CoachIntensity
  external: boolean
  internal: boolean
  noAudio: boolean
  orgOff: boolean
  managed: boolean
}

/** The Live coach switch as Settings shows it. No microphone forces it off. */
export function shownLiveCoachOn(saved: boolean, noAudio: boolean): boolean {
  return noAudio ? false : saved
}

/** The same reasons Settings disables the Live coach switch. */
export function liveCoachSwitchDisabled(input: { noAudio: boolean; orgOff: boolean; managed: boolean }): boolean {
  return input.noAudio || input.orgOff || input.managed
}

/**
 * What a click on the Live coach switch does. Settings and the dock both use this.
 * Turning it on asks first. Turning it off writes off. A computer with no audio does not write.
 */
export function liveCoachSwitchIntent(
  next: boolean,
  ctx: { noAudio: boolean; asking: boolean; saved: boolean }
): 'stay' | 'ask' | 'off' {
  if (ctx.noAudio) return 'stay'
  if (next) return ctx.asking ? 'stay' : 'ask'
  // Off always drops an open question. The caller writes the switch off only when it was saved on.
  return 'off'
}

/** What the dock draws from those choices. The words are the Settings → Coach words. */
export interface CoachDockRest {
  title: string
  on: boolean
  status: 'On' | 'Off'
  detail: string
  cadence: string | null
  recap: string
  showBrief: boolean
  openSettings: string
}

type CoachSettingsSlice = {
  liveCoach?: boolean
  liveCoachIntensity?: string
  preMeetingRecapExternal?: boolean
  preMeetingRecapInternal?: boolean
}

/** The same booleans Settings → Coach shows. A missing profile matches the defaults. */
export function coachDockFromSettings(
  settings: CoachSettingsSlice | null | undefined,
  flags: { noAudio: boolean; orgOff: boolean; managed?: boolean }
): CoachDockSettings {
  const raw = settings?.liveCoachIntensity
  const intensity = COACH_INTENSITIES.includes(raw as CoachIntensity) ? (raw as CoachIntensity) : 'standard'
  return {
    liveCoach: settings?.liveCoach === true,
    intensity,
    external: settings?.preMeetingRecapExternal !== false,
    internal: settings?.preMeetingRecapInternal === true,
    noAudio: flags.noAudio,
    orgOff: flags.orgOff,
    managed: flags.managed === true
  }
}

function recapSentence(external: boolean, internal: boolean): string {
  const recap = LIVE_COACH_COPY.recapSettings
  if (external && internal) return `${recap.title}. ${recap.external} and ${recap.internal} are on.`
  if (external) return `${recap.title}. ${recap.external} are on. ${recap.internal} stay off.`
  if (internal) return `${recap.title}. ${recap.internal} are on. ${recap.external} stay off.`
  return `${recap.title}. ${recap.external} and ${recap.internal} stay off.`
}

/** The dock's rest card. It cannot disagree with the Coach tab: off, no microphone, and organisation off all read as off. */
export function coachDockRest(input: CoachDockSettings): CoachDockRest {
  const copy = LIVE_COACH_COPY.settings
  const on = input.liveCoach && !input.noAudio && !input.orgOff
  const detail = input.noAudio
    ? copy.noAudio
    : input.orgOff
      ? LIVE_COACH_COPY.orgOff
      : on
        ? copy.descriptionOn
        : copy.description
  return {
    title: copy.title,
    on,
    status: on ? 'On' : 'Off',
    detail,
    cadence: on ? copy[input.intensity] : null,
    recap: recapSentence(input.external, input.internal),
    showBrief: input.external || input.internal,
    openSettings: 'Coach settings'
  }
}
