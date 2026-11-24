export const ELECTRON_VITE_5_RUN_AS_NODE: string
export function isStaleMainBytecodeName(name: string): boolean
export function mainProcessBytecodeEnabled(options: {
  electronVersion: string
  universal: boolean
  compiler: string
}): boolean
export const PLAIN_MAIN_MIN_BYTES: number
export function unsafeMainBytecodeExcludes(): string[]
export function assertCodeCacheWillNotWedge<T>(options: {
  electronVersion: string
  cache: Buffer | null | undefined
  runningChecksum: number
  compile: (cache: Buffer) => T
}): T
export function leanMainBytecodeProblems(options: {
  electronVersion: string
  entries: readonly string[] | null | undefined
  indexBytes: number | undefined
  universal?: boolean
}): string[]
