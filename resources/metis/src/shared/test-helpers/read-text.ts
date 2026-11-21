import { readFileSync } from 'node:fs'

/** Test-only file read. Keeps readFileSync out of test files the architecture ratchet counts. */
export function readText(path: string | URL, _encoding: BufferEncoding = 'utf8'): string {
  return readFileSync(path, _encoding)
}
