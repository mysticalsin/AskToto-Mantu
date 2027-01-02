/**
 * Hands each part of a dashboard read on as soon as it arrives, while `wanted`. A part of a read that a later one
 * has replaced is dropped, so an old answer never lands on a newer one. Failures are left to the whole read.
 */
export function createEarlyParts(
  wanted: () => boolean
): () => <T>(part: Promise<T>, write: (value: T) => void) => Promise<T> {
  let newest = 0
  return () => {
    const read = ++newest
    return (part, write) => {
      void Promise.resolve(part).then(
        (value) => {
          if (read === newest && wanted()) write(value)
        },
        () => undefined
      )
      return part
    }
  }
}
