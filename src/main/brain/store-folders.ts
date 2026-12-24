import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

const FOLDERS = ['meetings', join('entities', 'person'), join('entities', 'account'), join('entities', 'deal')]

/** Stores whose folders this process has made. Asking for all of them before every write held the app on a slow disk. */
const made = new Set<string>()

export function makeStoreFolders(root: string): void {
  if (made.has(root)) return
  for (const folder of FOLDERS) mkdirSync(join(root, folder), { recursive: true })
  made.add(root)
}

/** The next write makes them again. False: they were forgotten already, so a purge took them away. */
export const forgetStoreFolders = (root: string): boolean => made.delete(root)
