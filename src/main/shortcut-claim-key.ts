/** Electron accepts several spellings for the same modifier on macOS, Windows, and Linux.
 *  Claim one canonical form per platform so duplicate or alias bindings are caught consistently. */
export function shortcutClaimKey(accel: string): string {
  const isDarwin = process.platform === 'darwin'
  return accel
    .split('+')
    .map((part) => {
      const token = part.trim().toLowerCase()
      if (isDarwin) {
        if (
          token === 'command' ||
          token === 'cmd' ||
          token === 'meta' ||
          token === 'super' ||
          token === 'commandorcontrol' ||
          token === 'cmdorctrl'
        )
          return 'command'
        if (token === 'control' || token === 'ctrl') return 'control'
        if (token === 'option' || token === 'alt') return 'alt'
        if (token === 'escape' || token === 'esc') return 'escape'
        return token
      }
      if (token === 'commandorcontrol' || token === 'cmdorctrl' || token === 'control' || token === 'ctrl') {
        return 'control'
      }
      if (token === 'command' || token === 'cmd' || token === 'meta' || token === 'super') return 'super'
      if (token === 'option' || token === 'alt') return 'alt'
      if (token === 'escape' || token === 'esc') return 'escape'
      if (token === 'return' || token === 'enter') return 'return'
      return token
    })
    .sort()
    .join('+')
}
