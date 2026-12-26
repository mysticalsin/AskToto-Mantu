/**
 * Teams draws a purple ring on the active speaker's tile. This is a fixed pixel test.
 * No model. Blue meeting chrome (a pure blue or a Zoom blue) does not pass.
 */

/** True for the Teams speaking purple, false for blue, grey, green, and skin tones. */
export function isTeamsSpeakingPixel(r: number, g: number, b: number): boolean {
  if (b < 150 || r < 70 || g < 0) return false
  if (!(b > r && b > g)) return false
  if (b - g < 40) return false
  const ratio = r / b
  return ratio >= 0.4 && ratio <= 0.85
}
