/**
 * Reads the rows of a dictation database (flow.sqlite). It works on a copy in a folder of its own, so the program that
 * owns the database finds its files as it left them, and only the columns the parser knows are read: such a database
 * can hold audio.
 */
import { chmod, copyFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DICTATION_FIELDS, type DictationSqliteReader } from './external-history-importer'

const KNOWN_COLUMNS: ReadonlySet<string> = new Set(Object.values(DICTATION_FIELDS).flat())
const TEXT_COLUMNS: ReadonlySet<string> = new Set(DICTATION_FIELDS.text)
const quoted = (name: string): string => `"${name.replaceAll('"', '""')}"`

function readRows(file: string): Record<string, unknown>[] | null {
  // Asked for here and not imported at the top: only this import needs it.
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
  const db = new DatabaseSync(file)
  try {
    const columns = db
      .prepare(
        'SELECT m.name AS tableName, c.name AS columnName FROM sqlite_master AS m, pragma_table_info(m.name) AS c ' +
          "WHERE m.type = 'table' ORDER BY m.name"
      )
      .all() as { tableName: string; columnName: string }[]
    const withText = columns.filter((c) => TEXT_COLUMNS.has(c.columnName)).map((c) => c.tableName)
    const table = withText.find((name) => name.toLowerCase() === 'history') ?? withText[0]
    if (table === undefined) return null
    const wanted = columns.filter((c) => c.tableName === table && KNOWN_COLUMNS.has(c.columnName))
    const list = wanted.map((c) => quoted(c.columnName)).join(', ')
    return db.prepare(`SELECT ${list} FROM ${quoted(table)}`).all()
  } finally {
    db.close()
  }
}

export const readDictationDatabase: DictationSqliteReader = async (filePath) => {
  const folder = await mkdtemp(join(tmpdir(), 'metis-dictation-db-'))
  try {
    const copy = join(folder, 'archive.sqlite')
    await copyFile(filePath, copy)
    await chmod(copy, 0o600)
    // What the program has written and not yet folded into the file lives in the -wal file beside it.
    const hasWal = await copyFile(`${filePath}-wal`, `${copy}-wal`).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return false
        throw error
      }
    )
    if (hasWal) await chmod(`${copy}-wal`, 0o600)
    return readRows(copy)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}
