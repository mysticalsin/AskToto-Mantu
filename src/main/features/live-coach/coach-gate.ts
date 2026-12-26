import type { Settings } from '@shared/ipc'

/**
 * The coach is off until the person turns it on in Settings. Main reads this next to the organisation's switch before
 * any brief, consent or model check, so a coach that is off makes no call and records nothing.
 */
export const coachSwitchedOn = (settings: Pick<Settings, 'liveCoach'>): boolean => settings.liveCoach === true
