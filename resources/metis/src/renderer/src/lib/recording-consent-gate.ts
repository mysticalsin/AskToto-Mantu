/** Recording, listening, and automatic recording stay off until Settings consent is on. */
export function mediaAllowed(recordingConsent: boolean): {
  recording: boolean
  listening: boolean
  autoRecord: boolean
} {
  if (recordingConsent !== true) return { recording: false, listening: false, autoRecord: false }
  return { recording: true, listening: true, autoRecord: false }
}
