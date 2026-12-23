import { resolveLocalSpeechPackPolicy } from './model-policy-client'
import { getAdminLocalSpeechPackPolicy, getSettings } from './store'

export const SPEECH_DOWNLOADS_BLOCKED = 'Your organization turned off on-device speech.'

/** The company's `localSpeechPack: blocked`: no speech model is downloaded, installed ones stay usable. */
export const speechDownloadsBlocked = (): boolean =>
  resolveLocalSpeechPackPolicy(getSettings(), getAdminLocalSpeechPackPolicy()) === 'blocked'
