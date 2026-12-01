/**
 * Latest-wins guard for overlapping async lookups (for example `enumerateDevices` after a burst of device
 * changes). `next()` issues a ticket; the returned check is true only while no newer ticket has been issued,
 * so a slow older result can be ignored instead of overwriting a newer one.
 */
export function createLatestTicket(): { next: () => () => boolean } {
  let latest = 0
  return {
    next: () => {
      const mine = ++latest
      return () => mine === latest
    }
  }
}
