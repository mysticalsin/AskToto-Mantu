export type {
  MeetingApp,
  MeetingPlatform,
  MeetingUiNode,
  MeetingUiSnapshot,
  ParsedMeetingUi,
  SpeakerObservation,
  SpeakerObservationKind
} from './types'
export { acceptSpeakerName, cleanSpeakerText, foldSpeakerName } from './names'
export { appFromTitle, parseMeetingUi } from './parse-meeting-ui'
export { observationsFromOcr, type OcrTextLine } from './parse-ocr'
export {
  TEAMS_RING_OCR_KILL_SWITCH,
  detectTeamsActiveSpeakers,
  isTeamsSpeakingAccent,
  type ActiveSpeakerHit,
  type ActiveSpeakerKind,
  type PixelFrame,
  type TeamsActiveSpeakersResult
} from './teams-ring-pixel'
