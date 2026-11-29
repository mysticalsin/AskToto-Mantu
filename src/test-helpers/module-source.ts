import { existsSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

/**
 * Reads the real source text of a module for a source-contract test, addressing it by a relative
 * specifier (`./App`, `../renderer/src/lib/listen`) rather than by a file name with an extension.
 *
 * Resolution tries the same extensions a bundler tries, in that order, then `index.*`. A specifier
 * that is not relative, or that does not land on a source file, throws, so a renamed or removed
 * module fails the test instead of silently reading nothing. Declaration files are not source.
 * Content is the file's UTF-8 text.
 */
const EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.json']

export function readModuleSource(fromDir: string, specifier: string): { path: string; text: string } {
  const path = resolveRelative(fromDir, specifier)
  if (!path) throw new Error(`Module ${specifier} did not resolve to a source file from ${fromDir}`)
  return { path, text: readFileSync(path, 'utf8') }
}

function resolveRelative(fromDir: string, specifier: string): string | undefined {
  if (!specifier.startsWith('.')) return undefined
  const base = resolve(fromDir, specifier)
  for (const candidate of candidates(base)) {
    if (isDeclaration(candidate) || !isFile(candidate)) continue
    return candidate
  }
  return undefined
}

function candidates(base: string): string[] {
  return [...EXTENSIONS.map((ext) => base + ext), ...EXTENSIONS.map((ext) => join(base, `index${ext}`))]
}

function isDeclaration(file: string): boolean {
  return file.endsWith('.d.ts') || file.endsWith('.d.cts') || file.endsWith('.d.mts')
}

function isFile(file: string): boolean {
  return existsSync(file) && statSync(file).isFile()
}
