/** The identity of the installed voice model (stub: the build stage provides it). */
export const PINNED_EMBEDDING_SHA256 = ''

export function modelStamp(_path: string, _pinned: string = PINNED_EMBEDDING_SHA256): Promise<string | null> {
  return Promise.resolve(null)
}
