/**
 * What a finished meeting may ask for. A cloud coach does not wait on a summary path:
 * Dust can be configured while local and cloud summary are both unavailable.
 */
export interface MeetingStopInput {
  providerReady: boolean
  localSummaryReady: boolean
  localFallbackReady: boolean
  coachOn: boolean
}

export interface MeetingStopPlan {
  summarize: boolean
  coach: boolean
}

export function meetingStopPlan(input: MeetingStopInput): MeetingStopPlan {
  const summarize = input.providerReady || input.localSummaryReady || input.localFallbackReady
  return { summarize, coach: input.coachOn }
}
