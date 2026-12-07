/**
 * On-device speaker names from the meeting app's own speaking indicator.
 * Teams is implemented. Zoom, Meet, and Webex keep a slot and do not guess.
 */
export { isTeamsSpeakingPixel } from './color'
export {
  isActiveMeetingWindow,
  meetingAdapter,
  screenSpeakerGate,
  type GateInput,
  type GateReason,
  type MeetingAppId
} from './gate'
export { listIconBox, tilesFromLabels, type OcrLine, type TileBox } from './tiles'
export { scoreSpeakingTiles, SPEAKING_SCORE_ON, type NameScore, type PixelOrder, type ScoreFrame } from './scores'
export { createScoreTracker, SMOOTH_HITS, SMOOTH_ON, SMOOTH_WINDOW, type ScoreSample, type SpeakerEvent } from './track'
export {
  BIND_MIN_CONFIDENCE,
  BIND_MIN_SEGMENTS,
  bindClusters,
  INTERVAL_GAP_MS,
  MIN_OVERLAP_MS,
  type BindResult,
  type VoiceSegment
} from './align'
export {
  correctScreenSpeaker,
  noteLiveCluster,
  noteScreenScores,
  noteVoiceSegment,
  resetScreenSpeakers,
  screenSpeakerName,
  screenSpeakerSnapshot,
  setScreenPeople,
  setScreenUserName,
  type ScreenScoreInput,
  type ScreenSnapshot
} from './session'
