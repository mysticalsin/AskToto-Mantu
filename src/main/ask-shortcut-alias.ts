import { isSafeAccelerator } from '@shared/accelerator'
import { shortcutClaimKey } from './shortcut-claim-key'

export { shortcutClaimKey }

/** The retired command chord. It opens Ask and is not a Settings row. */
export const ASK_FROM_COMMAND_ACCELERATOR = 'CommandOrControl+Shift+M'

/** Windows treats CommandOrControl as Control. Claim keys do not, so compare those spellings here. */
function windowsClaimKey(accel: string): string {
  return accel
    .split('+')
    .map((part) => {
      const token = part.trim().toLowerCase()
      if (token === 'commandorcontrol' || token === 'cmdorctrl' || token === 'control' || token === 'ctrl') {
        return 'control'
      }
      return token
    })
    .sort()
    .join('+')
}

function ownerOf(
  claimedBy: Map<string, string>,
  claimKey: (accelerator: string) => string,
  chord: string
): string | undefined {
  const direct = claimedBy.get(claimKey(chord))
  if (direct) return direct
  if (process.platform !== 'win32') return undefined
  const want = windowsClaimKey(chord)
  for (const [held, owner] of claimedBy) {
    if (windowsClaimKey(held) === want) return owner
  }
  return undefined
}

/**
 * Register the retired command chord as a second Ask binding. Skip when Ask already owns that claim.
 * Another owner is left in place and reported. An unsafe chord is not registered. A thrown register error
 * is not copied into the log line.
 */
export function bindAskAlias(
  shortcuts: { register(accelerator: string, callback: () => void): boolean },
  claimedBy: Map<string, string>,
  failures: { action: string; accel: string }[],
  sendAsk: () => void,
  log: { warn(message: string, error?: unknown): void },
  claimKey: (accelerator: string) => string = shortcutClaimKey,
  accel: unknown = ASK_FROM_COMMAND_ACCELERATOR
): void {
  const chord = typeof accel === 'string' ? accel : ''
  if (!isSafeAccelerator(chord)) {
    log.warn(`[shortcuts] unsafe accelerator for ask: ${chord}`)
    failures.push({ action: 'ask', accel: chord })
    return
  }
  const key = claimKey(chord)
  const owner = ownerOf(claimedBy, claimKey, chord)
  if (owner === 'ask') return
  if (owner) {
    log.warn(`[shortcuts] duplicate accelerator for ask: ${chord} (already bound to ${owner})`)
    failures.push({ action: 'ask', accel: chord })
    return
  }
  try {
    const ok = shortcuts.register(chord, sendAsk)
    if (!ok) {
      log.warn(`[shortcuts] failed to register ask: ${chord}`)
      failures.push({ action: 'ask', accel: chord })
      return
    }
    claimedBy.set(key, 'ask')
  } catch {
    log.warn(`[shortcuts] invalid accelerator for ask: ${chord}`)
    failures.push({ action: 'ask', accel: chord })
  }
}
