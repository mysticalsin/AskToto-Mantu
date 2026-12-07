import { basename, join } from 'node:path'

/**
 * Where the temporary meeting audio lives. On Windows userData is under AppData\Roaming, which roaming profiles and folder
 * redirection can sync, so the audio goes under %LOCALAPPDATA% (same app folder name) instead. Elsewhere it is userData.
 * The data-rights eraser removes this root as well as the userData one.
 */
export function meetingAudioBase(
  userData: string,
  platform: NodeJS.Platform = process.platform,
  localAppData: string | null | undefined = process.env.LOCALAPPDATA
): string {
  return platform === 'win32' && localAppData ? join(localAppData, basename(userData)) : userData
}
