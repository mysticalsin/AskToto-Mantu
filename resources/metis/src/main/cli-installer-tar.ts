/**
 * Vendored minimal ustar reader shared by the managed CLI installer and its pinned-dependency checks.
 *
 * KNOWN LIMITATION: this reader is intentionally minimal: plain ustar headers only (name/prefix fields, octal sizes,
 * 512-byte blocks/padding). It does NOT understand GNU longname or PAX extended-header records for paths over the
 * ustar 100-char name limit; such an entry would extract under its truncated ustar name instead of the intended long
 * path. It silently skips (but correctly seeks past) any header type it doesn't recognize, including PAX global
 * headers, which real npm-published tarballs commonly carry, so those do not break extraction of the regular
 * files and directories we need.
 */

const TAR_BLOCK = 512

export interface TarEntry {
  name: string
  type: string
  data: Buffer
}

/** Read a NUL-terminated (or fully-padded) ASCII field out of a tar header block. */
function readTarField(header: Buffer, start: number, length: number): string {
  const slice = header.subarray(start, start + length)
  const nul = slice.indexOf(0)
  return slice.toString('utf8', 0, nul === -1 ? slice.length : nul)
}

/** Tar sizes are ASCII octal, NUL/space padded. Empty/garbage fields read as 0 rather than throwing —
 *  this is a minimal reader, not a validating one (see module doc comment). */
function readOctalField(header: Buffer, start: number, length: number): number {
  const raw = readTarField(header, start, length).trim()
  if (!raw) return 0
  const n = parseInt(raw, 8)
  return Number.isFinite(n) ? n : 0
}

/** Parse a ustar byte buffer into entries. Stops at the first all-zero header block (standard tar
 *  end-of-archive marker) or when fewer than 512 bytes remain. Every entry's data is fully materialized
 *  in memory — fine for CLI-sized npm packages (single-digit MB), not meant for huge archives. */
export function readTarEntries(tarBuf: Buffer): TarEntry[] {
  const entries: TarEntry[] = []
  let offset = 0
  while (offset + TAR_BLOCK <= tarBuf.length) {
    const header = tarBuf.subarray(offset, offset + TAR_BLOCK)
    if (header.every((b) => b === 0)) break

    const name = readTarField(header, 0, 100)
    const type = String.fromCharCode(header[156] || 0)
    const size = readOctalField(header, 124, 12)
    const prefix = readTarField(header, 345, 155)
    const fullName = prefix ? `${prefix}/${name}` : name

    offset += TAR_BLOCK
    const data = Buffer.from(tarBuf.subarray(offset, offset + size))
    offset += Math.ceil(size / TAR_BLOCK) * TAR_BLOCK

    entries.push({ name: fullName, type, data })
  }
  return entries
}
