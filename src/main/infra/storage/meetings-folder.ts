/**
 * meetings-folder.ts: the meetings folder with its README and index.md, and a free name in it. The folder can be a
 * cloud or network folder that answers late, so nothing here holds the main process.
 */
import { access, appendFile, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Settings } from '@shared/ipc'
import { formatIndexRow, INDEX_HEADER, README } from '../../transcript-markdown-documents'
import { resolveMeetingsFolder } from './paths'

/** Writes `text` unless the file is already there. */
async function writeNew(file: string, text: string): Promise<void> {
  try {
    await writeFile(file, text, { encoding: 'utf8', flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
}

const indexTurns = new Map<string, Promise<void>>()

/** One writer of a folder's index.md at a time: a row added while the file is being made ends under its header, and
 *  none is lost to a rewrite. */
export function inIndexTurn(folder: string, write: () => Promise<void>): Promise<void> {
  const turn = (indexTurns.get(folder) ?? Promise.resolve()).then(write)
  indexTurns.set(
    folder,
    turn.catch(() => undefined)
  )
  return turn
}

/** Ensure the meetings folder exists and is self-documenting (README + index). Safe to call repeatedly. A meeting is
 *  saved after this, so it never waits for a row that is still being written to an index that is there. */
export async function ensureMeetingsFolder(settings: Settings): Promise<string> {
  const folder = resolveMeetingsFolder(settings)
  const index = join(folder, 'index.md')
  try {
    await mkdir(folder, { recursive: true })
    await writeNew(join(folder, 'README.md'), README)
    if (!(await isThere(index))) await inIndexTurn(folder, () => writeNew(index, INDEX_HEADER))
  } catch {
    /* fail-open: folder may be offline/unwritable */
  }
  return folder
}

export async function appendIndexRow(
  folder: string,
  dateStr: string,
  title: string,
  mode: string,
  durMin: number,
  fileName: string
): Promise<void> {
  try {
    const index = join(folder, 'index.md')
    await inIndexTurn(folder, async () => {
      await writeNew(index, INDEX_HEADER)
      await appendFile(index, formatIndexRow(dateStr, title, mode, durMin, fileName), 'utf8')
    })
  } catch {
    /* ignore */
  }
}

const isThere = (file: string): Promise<boolean> =>
  access(file).then(
    () => true,
    () => false
  )

/** The path for a new `<name>.md`, or `<name>-2.md`, `-3.md`… while that name is taken. */
export async function freeFile(folder: string, name: string): Promise<string> {
  let file = join(folder, `${name}.md`)
  for (let n = 2; await isThere(file); n++) file = join(folder, `${name}-${n}.md`)
  return file
}
