/**
 * Test-only: a permissive fake filesystem for launcher tests that use made-up paths. Listed paths are root-owned
 * regular files, everything else is a root-owned folder. The real owner/mode rules are exercised in
 * stdio-launch-hardening.test.ts. Never imported by production code.
 */
import type { FileInfo } from '../stdio-posix-trust'

export const permissiveFs = (files: readonly string[]) => ({
  fileInfo: (p: string): FileInfo => ({
    uid: 0,
    mode: files.includes(p) ? 0o100755 : 0o040755,
    dev: 1,
    ino: 1,
    size: 1,
    mtimeMs: 1
  }),
  listChildren: async () => []
})
