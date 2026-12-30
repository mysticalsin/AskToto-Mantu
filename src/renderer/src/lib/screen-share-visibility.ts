import { hiddenFromScreenShare } from '@shared/screen-share-visibility'

export type ScreenShareVisibility = 'hidden' | 'visible'

/**
 * The bar's eye toggle. `hiddenNow` is the renderer's current contentProtection (true = hidden from
 * screen shares and recordings); the write asks main for the opposite. Hiding from a screen share is
 * invisible on the user's own screen, so the toggle is confirmed explicitly through `announce`.
 */
export async function toggleScreenShareVisibility(
  hiddenNow: boolean,
  patch: (p: { contentProtection: boolean }) => Promise<{ contentProtection: boolean }>,
  announce: (state: ScreenShareVisibility) => void
): Promise<void> {
  const nextHidden = !hiddenNow
  const applied = await patch({ contentProtection: nextHidden })
  // Main may keep the old value (a locked key, a refused caller): then nothing changed and the eye
  // stays as it was, so there is nothing to confirm.
  if (applied.contentProtection === nextHidden) announce(hiddenFromScreenShare(nextHidden) ? 'hidden' : 'visible')
}
