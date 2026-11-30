/**
 * The screen speaker signal runs only with screen permission and screen context,
 * and only while a supported meeting app is the front window. Other apps are
 * recognised so a later adapter can turn on without a new call site.
 */

export type MeetingAppId = 'teams' | 'zoom' | 'meet' | 'webex'

export type GateReason =
  | 'permission'
  | 'screen-off'
  | 'excluded'
  | 'private-window'
  | 'no-meeting-app'
  | 'adapter-pending'

export interface GateInput {
  platform: 'darwin' | 'win32' | 'other'
  bundleId?: string
  title?: string
  permission: 'granted' | 'revoked' | 'unknown'
  screenContextOn: boolean
  excluded: boolean
  privateWindow: boolean
}

export interface MeetingAdapter {
  id: MeetingAppId
  /** False until that app's indicator is implemented. Scores are not accepted. */
  supported: boolean
}

const TEAMS_BUNDLES = new Set(['com.microsoft.teams', 'com.microsoft.teams2'])

export function meetingAdapter(input: Pick<GateInput, 'bundleId' | 'title'>): MeetingAdapter | null {
  const bundle = (input.bundleId ?? '').trim().toLowerCase()
  const title = (input.title ?? '').trim().toLowerCase()
  if (TEAMS_BUNDLES.has(bundle) || title.includes('microsoft teams')) return { id: 'teams', supported: true }
  if (bundle === 'us.zoom.xos' || title.includes('zoom meeting')) return { id: 'zoom', supported: false }
  if (title.includes('google meet')) return { id: 'meet', supported: false }
  if (bundle === 'com.cisco.webexmeetings' || title.includes('webex')) return { id: 'webex', supported: false }
  return null
}

export function screenSpeakerGate(
  input: GateInput
): { ok: true; adapter: 'teams' } | { ok: false; reason: GateReason } {
  if (input.permission !== 'granted') return { ok: false, reason: 'permission' }
  if (!input.screenContextOn) return { ok: false, reason: 'screen-off' }
  if (input.excluded) return { ok: false, reason: 'excluded' }
  if (input.privateWindow) return { ok: false, reason: 'private-window' }
  const adapter = meetingAdapter(input)
  if (!adapter) return { ok: false, reason: 'no-meeting-app' }
  if (!adapter.supported) return { ok: false, reason: 'adapter-pending' }
  return { ok: true, adapter: 'teams' }
}
