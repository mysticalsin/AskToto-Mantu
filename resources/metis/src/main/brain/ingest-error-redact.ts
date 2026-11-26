/** Raw exception messages can embed full absolute paths (fs errors like ENOENT quote the whole path,
 *  Windows username included). The ledger key next to the message already identifies the file, so the
 *  path inside the error text is pure disclosure with no diagnostic value once it reaches the renderer —
 *  a tooltip screenshot pasted into a support channel would leak the local directory layout. Collapse
 *  any drive-rooted or home-rooted path down to its basename before the string leaves the main process. */
export function redactPathsInError(error: string): string {
  return error.replace(/(?:[A-Za-z]:[\\/]|\/(?:Users|home)\/)[^\s'"`)\]}]+/g, (p) => {
    const base = p.split(/[\\/]/).filter(Boolean).pop() ?? ''
    return base ? `…${base}` : '…'
  })
}
