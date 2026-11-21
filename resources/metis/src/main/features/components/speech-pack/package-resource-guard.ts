/** Reject a package file whose owner is not the bundle owner, or that is group- or world-writable. */
export function packageResourceRejected(file: { uid: number; mode: number }, bundleUid: number): boolean {
  return file.uid !== bundleUid || (file.mode & 0o022) !== 0
}
