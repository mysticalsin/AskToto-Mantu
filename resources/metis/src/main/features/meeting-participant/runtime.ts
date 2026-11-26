/**
 * CAP-41 desktop runtime: the process-wide service, wired to the real settings, the managed Operator transport and the
 * scheduler poll. Started and stopped from `startOperatorRuntime` / `stopOperatorRuntime` (the Operator runtime already
 * owns the "is there a usable Operator connection" decision), so it never runs for an unmanaged seat and `index.ts`
 * does not grow. Electron-free apart from the machine id read in `license.ts`.
 */
import { resolveOperatorBaseUrl, type OperatorTransportSettings } from '@shared/operator'
import { DEFAULT_SETTINGS } from '@shared/ipc'
import { startMeetingParticipantPoll } from '../../infra/scheduler/meeting-participant-poll'
import { getDurableMachineId } from '../../license'
import { hashOperatorId } from '../../operator-hmac-sign'
import { operatorManagedCredential } from '../../operator-seat'
import { getSettings as getStoreSettings } from '../../store'
import { OperatorMeetingClient } from './client'
import { createMeetingsInbox } from './inbox'
import { MeetingParticipantService, STATUS_POLL_MS, type MeetingParticipantSettingsView } from './service'

export type MeetingParticipantRuntimeSettings = OperatorTransportSettings & Partial<MeetingParticipantSettingsView>

let currentSettings: (() => MeetingParticipantRuntimeSettings) | null = null
let stopPoll: (() => void) | null = null

function settingsView(): MeetingParticipantSettingsView {
  const s = currentSettings?.()
  return {
    meetingParticipantOptIn: s?.meetingParticipantOptIn === true,
    meetingParticipantDelivery: s?.meetingParticipantDelivery ?? DEFAULT_SETTINGS.meetingParticipantDelivery
  }
}

function currentClient(): OperatorMeetingClient | null {
  const s = currentSettings?.()
  if (!s) return null
  const baseUrl = resolveOperatorBaseUrl(s)
  const secret = operatorManagedCredential(s)
  // An ephemeral identity can be refused by the licence-device check; do not register intents from one.
  const machineId = getDurableMachineId()
  if (!baseUrl || !secret || !machineId) return null
  return new OperatorMeetingClient({ baseUrl, secret, deviceId: hashOperatorId(machineId) })
}

const inbox = createMeetingsInbox(getStoreSettings)

const service = new MeetingParticipantService({
  settings: settingsView,
  client: currentClient,
  now: Date.now,
  inbox: () => inbox
})

export function getMeetingParticipantService(): MeetingParticipantService {
  return service
}

export function startMeetingParticipantRuntime(getSettings: () => MeetingParticipantRuntimeSettings): void {
  stopMeetingParticipantRuntime()
  currentSettings = getSettings
  stopPoll = startMeetingParticipantPoll(() => void service.poll().catch(() => undefined), STATUS_POLL_MS)
}

/** Stops the poll only. The tracked intents survive an Operator runtime restart (every settings save restarts it). */
export function stopMeetingParticipantRuntime(): void {
  stopPoll?.()
  stopPoll = null
  currentSettings = null
}

export function resetMeetingParticipantStateForTests(): void {
  stopMeetingParticipantRuntime()
  service.reset()
}
