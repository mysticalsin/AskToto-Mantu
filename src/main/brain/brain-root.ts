import { join } from 'node:path'
import type { Settings } from '@shared/ipc'
import { memoryRelRoot } from '../memory-partition/memory-access'
import { resolveMeetingsFolder } from '../transcripts'

/**
 * Where the knowledge store lives (Métis 2.12 G19). It is the derived memory of one verified owner, so the root is
 * the partition in force: `.brain/` for the owner that adopted the single-owner data, `.brain-p-<id>/` for every
 * other owner, and a root that never exists while nobody is verified. The meetings themselves stay where they are.
 */
export function brainRelDir(): string {
  return memoryRelRoot()
}

/** Sits beside the partition root: the preserved index copies of one owner are never listed under another. */
export function brainPreservedRelDir(): string {
  return `${memoryRelRoot()}-preserved`
}

export function brainDir(settings: Settings, relRoot: string = brainRelDir()): string {
  return join(resolveMeetingsFolder(settings), relRoot)
}

/** The erasure suppression list (forget-suppress.ts). Named here so store.ts can keep it across a rebuild without a cycle. */
export const FORGOTTEN_FILE = 'forgotten.json'

/** "Keep apart" answers on suggested duplicate companies (company-suggestions.ts): a person's choice. */
export const COMPANY_KEEP_APART_FILE = 'company-keep-apart.json'

/** Past calendar events and who was forgotten in them (agenda-memory.ts). */
export const AGENDA_MEMORY_FILE = 'agenda-memory.json'

/** Root files declared here that no meeting can bring back (a person's choice, the calendar), so a rebuild keeps them. */
export const BRAIN_ROOT_KEPT_FILES = [FORGOTTEN_FILE, COMPANY_KEEP_APART_FILE, AGENDA_MEMORY_FILE] as const
