import { inflateRawSync, inflateSync } from 'node:zlib'

/**
 * Pure-Node offline document normalizer for composer attachments (zero external dependencies, zero
 * network calls, zero remote asset loads). Converts PDF, DOCX, PPTX, XLSX, ODT/ODS/ODP, EML, HTML,
 * and SVG buffers into bounded canonical UTF-8 Markdown so downstream Ask/Brain flows quote them as
 * untrusted `document` data via `quoteAsData`.
 *
 * Security limits guard against zip bombs, XML entity expansion, huge spreadsheets, and corrupt streams.
 */

export const DOC_NORMALIZER_LIMITS = Object.freeze({
  maxZipEntries: 512,
  maxEntryUncompressedBytes: 16 * 1024 * 1024,
  maxTotalUncompressedBytes: 32 * 1024 * 1024,
  maxZipExpansionRatio: 100,
  maxTableCells: 10_000,
  maxPdfStreams: 512,
  maxOutputChars: 120_000
})

export type DocumentNormalizerResult =
  | { ok: true; markdown: string; truncated: boolean }
  | { ok: false; reason: 'invalid-magic' | 'zip-limit' | 'empty-content' | 'unsupported' }

const XML_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' '
}

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (full, body: string) => {
    if (body[0] === '#') {
      const cp = body[1]?.toLowerCase() === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10)
      if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff) return ''
      try {
        return String.fromCodePoint(cp)
      } catch {
        return ''
      }
    }
    return XML_ENTITIES[body.toLowerCase()] ?? full
  })
}

function stripTags(xml: string): string {
  return decodeEntities(xml.replace(/<[^>]+>/g, ' '))
    .replace(/[ \t]+/g, ' ')
    .trim()
}

function normalizeWhitespace(raw: string): string {
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function boundOutput(raw: string): DocumentNormalizerResult {
  const clean = normalizeWhitespace(raw)
  if (!clean) return { ok: false, reason: 'empty-content' }
  if (clean.length <= DOC_NORMALIZER_LIMITS.maxOutputChars) {
    return { ok: true, markdown: clean, truncated: false }
  }
  const suffix = '\n\n[Document truncated to fit attachment limit.]'
  const head = clean.slice(0, DOC_NORMALIZER_LIMITS.maxOutputChars - suffix.length).trimEnd()
  return { ok: true, markdown: head + suffix, truncated: true }
}

// ── Bounded ZIP reader (OOXML + ODF) ─────────────────────────────────────────────────────────────────

function isZipMagic(buf: Buffer): boolean {
  return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05)
}

function findEocdOffset(buf: Buffer): number {
  const minOffset = Math.max(0, buf.length - 65_557)
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf[i] === 0x50 && buf[i + 1] === 0x4b && buf[i + 2] === 0x05 && buf[i + 3] === 0x06) {
      return i
    }
  }
  return -1
}

function readZipEntries(
  buf: Buffer,
  wanted: (name: string) => boolean
): { ok: true; entries: Map<string, Buffer> } | { ok: false; reason: 'invalid-magic' | 'zip-limit' } {
  if (!isZipMagic(buf)) return { ok: false, reason: 'invalid-magic' }
  const eocd = findEocdOffset(buf)
  if (eocd < 0) return { ok: false, reason: 'invalid-magic' }
  const totalEntries = buf.readUInt16LE(eocd + 10)
  const cdSize = buf.readUInt32LE(eocd + 12)
  const cdOffset = buf.readUInt32LE(eocd + 16)
  if (totalEntries > DOC_NORMALIZER_LIMITS.maxZipEntries) return { ok: false, reason: 'zip-limit' }
  if (cdOffset + cdSize > buf.length) return { ok: false, reason: 'invalid-magic' }

  const entries = new Map<string, Buffer>()
  let cursor = cdOffset
  let totalUncompressed = 0
  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > buf.length) return { ok: false, reason: 'invalid-magic' }
    if (buf.readUInt32LE(cursor) !== 0x02014b50) return { ok: false, reason: 'invalid-magic' }
    const method = buf.readUInt16LE(cursor + 10)
    const compressedSize = buf.readUInt32LE(cursor + 20)
    const uncompressedSize = buf.readUInt32LE(cursor + 24)
    const nameLen = buf.readUInt16LE(cursor + 28)
    const extraLen = buf.readUInt16LE(cursor + 30)
    const commentLen = buf.readUInt16LE(cursor + 32)
    const localOffset = buf.readUInt32LE(cursor + 42)
    const name = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8')
    cursor += 46 + nameLen + extraLen + commentLen

    if (name.includes('..') || name.endsWith('/')) continue
    if (uncompressedSize > DOC_NORMALIZER_LIMITS.maxEntryUncompressedBytes) {
      return { ok: false, reason: 'zip-limit' }
    }
    if (compressedSize > 0 && uncompressedSize / compressedSize > DOC_NORMALIZER_LIMITS.maxZipExpansionRatio) {
      return { ok: false, reason: 'zip-limit' }
    }
    if (!wanted(name)) continue
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) {
      return { ok: false, reason: 'invalid-magic' }
    }
    const localNameLen = buf.readUInt16LE(localOffset + 26)
    const localExtraLen = buf.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + localNameLen + localExtraLen
    const dataEnd = dataStart + compressedSize
    if (dataEnd > buf.length) return { ok: false, reason: 'invalid-magic' }

    const rawSlice = buf.subarray(dataStart, dataEnd)
    let inflated: Buffer
    try {
      if (method === 0) {
        inflated = Buffer.from(rawSlice)
      } else if (method === 8) {
        inflated = inflateRawSync(rawSlice, { maxOutputLength: DOC_NORMALIZER_LIMITS.maxEntryUncompressedBytes })
      } else {
        continue
      }
    } catch {
      return { ok: false, reason: 'zip-limit' }
    }
    if (compressedSize > 0 && inflated.length / compressedSize > DOC_NORMALIZER_LIMITS.maxZipExpansionRatio) {
      return { ok: false, reason: 'zip-limit' }
    }
    totalUncompressed += inflated.length
    if (totalUncompressed > DOC_NORMALIZER_LIMITS.maxTotalUncompressedBytes) {
      return { ok: false, reason: 'zip-limit' }
    }
    entries.set(name, inflated)
  }
  return { ok: true, entries }
}

// ── Office formats (DOCX, PPTX, XLSX, ODF) ───────────────────────────────────────────────────────────

function extractDocxXml(xml: string): string {
  const out: string[] = []
  // Render tables and paragraphs in document order by scanning top-level blocks inside <w:body>.
  const bodyMatch = /<w:body\b[^>]*>([\s\S]*?)<\/w:body>/i.exec(xml)
  const src = bodyMatch ? bodyMatch[1] : xml
  const blockRe = /<w:(tbl|p)\b[^>]*>[\s\S]*?<\/w:\1>/gi
  let cellCount = 0
  let match: RegExpExecArray | null
  while ((match = blockRe.exec(src)) !== null) {
    const tag = match[1].toLowerCase()
    const chunk = match[0]
    if (tag === 'tbl') {
      const rows: string[][] = []
      const rowRe = /<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/gi
      let rm: RegExpExecArray | null
      while ((rm = rowRe.exec(chunk)) !== null) {
        const cells: string[] = []
        const cellRe = /<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/gi
        let cm: RegExpExecArray | null
        while ((cm = cellRe.exec(rm[1])) !== null) {
          if (++cellCount > DOC_NORMALIZER_LIMITS.maxTableCells) break
          cells.push(extractWordRuns(cm[1]).replace(/\|/g, '\\|').replace(/\n+/g, ' '))
        }
        if (cells.length > 0) rows.push(cells)
        if (cellCount > DOC_NORMALIZER_LIMITS.maxTableCells) break
      }
      if (rows.length > 0) out.push(formatMarkdownTable(rows))
    } else {
      const text = extractWordRuns(chunk)
      if (!text) continue
      const heading = /<w:pStyle\b[^>]*w:val="(?:Heading|Titre)(\d)"/i.exec(chunk)
      if (heading) {
        const level = Math.min(6, Math.max(1, Number(heading[1])))
        out.push(`${'#'.repeat(level)} ${text}`)
      } else if (/<w:numPr\b/i.test(chunk)) {
        out.push(`- ${text}`)
      } else {
        out.push(text)
      }
    }
  }
  return out.join('\n\n')
}

function extractWordRuns(xml: string): string {
  const withBreaks = xml.replace(/<w:tab\b[^>]*\/>/gi, '\t').replace(/<w:br\b[^>]*\/>/gi, '\n')
  const parts: string[] = []
  const textRe = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/gi
  let m: RegExpExecArray | null
  while ((m = textRe.exec(withBreaks)) !== null) parts.push(decodeEntities(m[1]))
  return parts.join('').replace(/[ \t]+/g, ' ').trim()
}

function formatMarkdownTable(rows: string[][]): string {
  if (rows.length === 0) return ''
  const cols = Math.max(...rows.map((r) => r.length))
  const padRow = (r: string[]): string =>
    `| ${Array.from({ length: cols }, (_, i) => (r[i] ?? '').trim()).join(' | ')} |`
  const header = padRow(rows[0])
  const sep = `| ${Array.from({ length: cols }, () => '---').join(' | ')} |`
  const body = rows.slice(1).map(padRow)
  return [header, sep, ...body].join('\n')
}

function numericPathSort(a: string, b: string): number {
  const na = Number(/(\d+)\.xml$/i.exec(a)?.[1] ?? 0)
  const nb = Number(/(\d+)\.xml$/i.exec(b)?.[1] ?? 0)
  return na - nb || a.localeCompare(b)
}

function normalizeDocx(buf: Buffer): DocumentNormalizerResult {
  const zip = readZipEntries(buf, (n) => /^word\/(document|header\d+|footer\d+)\.xml$/i.test(n))
  if (!zip.ok) return zip
  const doc = zip.entries.get('word/document.xml')
  if (!doc) return { ok: false, reason: 'invalid-magic' }
  const parts: string[] = []
  const body = extractDocxXml(doc.toString('utf8'))
  if (body) parts.push(body)
  return boundOutput(parts.join('\n\n'))
}

function extractDrawingParagraphs(xml: string): string[] {
  const lines: string[] = []
  const pRe = /<a:p\b[^>]*>([\s\S]*?)<\/a:p>/gi
  let pm: RegExpExecArray | null
  while ((pm = pRe.exec(xml)) !== null) {
    const runs: string[] = []
    const tRe = /<a:t\b[^>]*>([\s\S]*?)<\/a:t>/gi
    let tm: RegExpExecArray | null
    while ((tm = tRe.exec(pm[1])) !== null) runs.push(decodeEntities(tm[1]))
    const line = runs.join('').replace(/[ \t]+/g, ' ').trim()
    if (line) lines.push(line)
  }
  return lines
}

function normalizePptx(buf: Buffer): DocumentNormalizerResult {
  const zip = readZipEntries(
    buf,
    (n) => /^ppt\/slides\/slide\d+\.xml$/i.test(n) || /^ppt\/notesSlides\/notesSlide\d+\.xml$/i.test(n)
  )
  if (!zip.ok) return zip
  const slides = [...zip.entries.keys()].filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k)).sort(numericPathSort)
  if (slides.length === 0) return { ok: false, reason: 'invalid-magic' }
  const sections: string[] = []
  for (const slidePath of slides) {
    const num = /(\d+)\.xml$/i.exec(slidePath)?.[1] ?? ''
    const lines = extractDrawingParagraphs(zip.entries.get(slidePath)!.toString('utf8'))
    const notesBuf = zip.entries.get(`ppt/notesSlides/notesSlide${num}.xml`)
    const notes = notesBuf ? extractDrawingParagraphs(notesBuf.toString('utf8')).filter((l) => l !== num) : []
    if (lines.length === 0 && notes.length === 0) continue
    const block = [`## Slide ${num}`, ...lines]
    if (notes.length > 0) block.push(`Notes: ${notes.join(' ')}`)
    sections.push(block.join('\n'))
  }
  return boundOutput(sections.join('\n\n'))
}

function parseSharedStrings(xml: string): string[] {
  const out: string[] = []
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/gi
  let sm: RegExpExecArray | null
  while ((sm = siRe.exec(xml)) !== null) {
    const parts: string[] = []
    const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/gi
    let tm: RegExpExecArray | null
    while ((tm = tRe.exec(sm[1])) !== null) parts.push(decodeEntities(tm[1]))
    out.push(parts.join(''))
  }
  return out
}

function columnIndex(cellRef: string): number {
  const letters = /^[A-Z]+/i.exec(cellRef)?.[0]?.toUpperCase() ?? ''
  let col = 0
  for (let i = 0; i < letters.length; i++) col = col * 26 + (letters.charCodeAt(i) - 64)
  return Math.max(0, col - 1)
}

function normalizeXlsx(buf: Buffer): DocumentNormalizerResult {
  const zip = readZipEntries(
    buf,
    (n) => n === 'xl/sharedStrings.xml' || n === 'xl/workbook.xml' || /^xl\/worksheets\/sheet\d+\.xml$/i.test(n)
  )
  if (!zip.ok) return zip
  const sheets = [...zip.entries.keys()]
    .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
    .sort(numericPathSort)
  if (sheets.length === 0) return { ok: false, reason: 'invalid-magic' }
  const shared = zip.entries.has('xl/sharedStrings.xml')
    ? parseSharedStrings(zip.entries.get('xl/sharedStrings.xml')!.toString('utf8'))
    : []
  const sheetNames: string[] = []
  if (zip.entries.has('xl/workbook.xml')) {
    const wb = zip.entries.get('xl/workbook.xml')!.toString('utf8')
    const sRe = /<sheet\b[^>]*name="([^"]+)"/gi
    let m: RegExpExecArray | null
    while ((m = sRe.exec(wb)) !== null) sheetNames.push(decodeEntities(m[1]))
  }

  let totalCells = 0
  const sections: string[] = []
  for (let idx = 0; idx < sheets.length; idx++) {
    const xml = zip.entries.get(sheets[idx])!.toString('utf8')
    const rows: string[][] = []
    const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/gi
    let rm: RegExpExecArray | null
    while ((rm = rowRe.exec(xml)) !== null) {
      const row: string[] = []
      const cellRe = /<c\b([^>]*)>([\s\S]*?)<\/c>/gi
      let cm: RegExpExecArray | null
      while ((cm = cellRe.exec(rm[1])) !== null) {
        if (++totalCells > DOC_NORMALIZER_LIMITS.maxTableCells) break
        const attrs = cm[1]
        const inner = cm[2]
        const ref = /\br="([A-Z]+\d+)"/i.exec(attrs)?.[1]
        const type = /\bt="([^"]+)"/i.exec(attrs)?.[1] ?? ''
        let val = ''
        if (type === 's') {
          const v = /<v>([\s\S]*?)<\/v>/i.exec(inner)?.[1]
          val = v !== undefined ? (shared[Number(v)] ?? '') : ''
        } else if (type === 'inlineStr') {
          val = stripTags(inner)
        } else {
          const v = /<v>([\s\S]*?)<\/v>/i.exec(inner)?.[1]
          val = v !== undefined ? decodeEntities(v) : ''
        }
        const cleanVal = val.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim()
        if (ref) {
          const ci = columnIndex(ref)
          if (ci < 64) row[ci] = cleanVal
        } else {
          row.push(cleanVal)
        }
      }
      if (row.some((cell) => cell && cell.length > 0)) rows.push(row)
      if (totalCells > DOC_NORMALIZER_LIMITS.maxTableCells) break
    }
    if (rows.length > 0) {
      const title = sheetNames[idx] || `Sheet ${idx + 1}`
      sections.push(`## ${title}\n${formatMarkdownTable(rows)}`)
    }
    if (totalCells > DOC_NORMALIZER_LIMITS.maxTableCells) break
  }
  return boundOutput(sections.join('\n\n'))
}

function normalizeOdf(buf: Buffer): DocumentNormalizerResult {
  const zip = readZipEntries(buf, (n) => n === 'content.xml')
  if (!zip.ok) return zip
  const content = zip.entries.get('content.xml')
  if (!content) return { ok: false, reason: 'invalid-magic' }
  const xml = content.toString('utf8')
  const blocks: string[] = []
  const re = /<(text:h|text:p|table:table-row)\b[^>]*>([\s\S]*?)<\/\1>/gi
  let m: RegExpExecArray | null
  let cells = 0
  while ((m = re.exec(xml)) !== null) {
    const tag = m[1].toLowerCase()
    if (tag === 'table:table-row') {
      const row: string[] = []
      const cellRe = /<table:table-cell\b[^>]*>([\s\S]*?)<\/table:table-cell>/gi
      let cm: RegExpExecArray | null
      while ((cm = cellRe.exec(m[2])) !== null) {
        if (++cells > DOC_NORMALIZER_LIMITS.maxTableCells) break
        const txt = stripTags(cm[1]).replace(/\|/g, '\\|')
        if (txt) row.push(txt)
      }
      if (row.length > 0) blocks.push(`| ${row.join(' | ')} |`)
    } else {
      const text = stripTags(m[2])
      if (!text) continue
      blocks.push(tag === 'text:h' ? `## ${text}` : text)
    }
  }
  return boundOutput(blocks.join('\n\n'))
}

// ── PDF text extractor (pure Node zlib, uncompressed + FlateDecode + ToUnicode CMap) ─────────────────

function decodePdfLiteral(raw: string): string {
  let out = ''
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    if (ch !== '\\') {
      out += ch
      continue
    }
    const next = raw[++i]
    if (next === undefined) break
    if (next === 'n') out += '\n'
    else if (next === 'r') out += '\r'
    else if (next === 't') out += '\t'
    else if (next === 'b') out += '\b'
    else if (next === 'f') out += '\f'
    else if (next === '\n' || next === '\r') {
      if (next === '\r' && raw[i + 1] === '\n') i++
    } else if (next >= '0' && next <= '7') {
      let oct = next
      if (raw[i + 1] >= '0' && raw[i + 1] <= '7') oct += raw[++i]
      if (raw[i + 1] >= '0' && raw[i + 1] <= '7') oct += raw[++i]
      out += String.fromCharCode(parseInt(oct, 8))
    } else {
      out += next
    }
  }
  return out
}

function decodePdfHex(hex: string, cmap: ReadonlyMap<string, string>): string {
  const clean = hex.replace(/\s+/g, '').toUpperCase()
  if (!clean) return ''
  if (cmap.size > 0) {
    let mapped = ''
    let matchedAny = false
    for (const width of [4, 2]) {
      if (clean.length % width !== 0) continue
      let candidate = ''
      let hits = 0
      for (let i = 0; i < clean.length; i += width) {
        const key = clean.slice(i, i + width)
        const val = cmap.get(key)
        if (val !== undefined) {
          candidate += val
          hits++
        }
      }
      if (hits > 0 && hits * width >= clean.length / 2) {
        mapped = candidate
        matchedAny = true
        break
      }
    }
    if (matchedAny) return mapped
  }
  const padded = clean.length % 2 === 1 ? `${clean}0` : clean
  const bytes = Buffer.from(padded, 'hex')
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let out = ''
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1])
    }
    return out
  }
  return bytes.toString('latin1')
}

function parseToUnicodeCMap(text: string, target: Map<string, string>): void {
  const decodeTargetHex = (hex: string): string => {
    const clean = hex.replace(/\s+/g, '')
    if (clean.length % 4 === 0 && clean.length >= 4) {
      let s = ''
      for (let i = 0; i < clean.length; i += 4) s += String.fromCharCode(parseInt(clean.slice(i, i + 4), 16))
      return s
    }
    return Buffer.from(clean.length % 2 ? `${clean}0` : clean, 'hex').toString('latin1')
  }
  const bfCharRe = /beginbfchar([\s\S]*?)endbfchar/g
  let m: RegExpExecArray | null
  while ((m = bfCharRe.exec(text)) !== null) {
    const pairRe = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g
    let pm: RegExpExecArray | null
    while ((pm = pairRe.exec(m[1])) !== null) {
      target.set(pm[1].toUpperCase(), decodeTargetHex(pm[2]))
    }
  }
  const bfRangeRe = /beginbfrange([\s\S]*?)endbfrange/g
  while ((m = bfRangeRe.exec(text)) !== null) {
    const rangeRe = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g
    let rm: RegExpExecArray | null
    while ((rm = rangeRe.exec(m[1])) !== null) {
      const start = parseInt(rm[1], 16)
      const end = parseInt(rm[2], 16)
      const base = parseInt(rm[3], 16)
      const width = rm[1].length
      const span = Math.min(256, Math.max(0, end - start))
      for (let offset = 0; offset <= span; offset++) {
        const key = (start + offset).toString(16).toUpperCase().padStart(width, '0')
        target.set(key, String.fromCodePoint(base + offset))
      }
    }
  }
}

function extractTextFromPdfContent(content: string, cmap: ReadonlyMap<string, string>): string {
  const chunks: string[] = []
  const btRe = /\bBT\b([\s\S]*?)\bET\b/g
  let bm: RegExpExecArray | null
  while ((bm = btRe.exec(content)) !== null) {
    const block = bm[1]
    const lineParts: string[] = []
    let i = 0
    while (i < block.length) {
      const ch = block[i]
      if (ch === '(') {
        let depth = 1
        let j = i + 1
        while (j < block.length && depth > 0) {
          if (block[j] === '\\') {
            j += 2
            continue
          }
          if (block[j] === '(') depth++
          else if (block[j] === ')') depth--
          j++
        }
        const lit = decodePdfLiteral(block.slice(i + 1, j - 1))
        if (lit) lineParts.push(lit)
        i = j
      } else if (ch === '<' && block[i + 1] !== '<') {
        const end = block.indexOf('>', i + 1)
        if (end < 0) break
        const hex = decodePdfHex(block.slice(i + 1, end), cmap)
        if (hex) lineParts.push(hex)
        i = end + 1
      } else if (ch === 'T' && (block[i + 1] === '*' || block[i + 1] === 'd' || block[i + 1] === 'D')) {
        lineParts.push('\n')
        i += 2
      } else {
        i++
      }
    }
    const text = lineParts
      .join('')
      .replace(/[^\t\n\r\x20-\x7e\u00a0-\uffff]/g, '')
      .replace(/[ \t]+/g, ' ')
      .trim()
    if (text) chunks.push(text)
  }
  return chunks.join('\n')
}

function normalizePdf(buf: Buffer): DocumentNormalizerResult {
  if (buf.length < 5 || buf.subarray(0, 5).toString('latin1') !== '%PDF-') {
    return { ok: false, reason: 'invalid-magic' }
  }
  const raw = buf.toString('latin1')
  const streams: string[] = []
  const cmap = new Map<string, string>()
  const streamRe = /<<([\s\S]{0,2048}?)>>\s*stream\r?\n/g
  let m: RegExpExecArray | null
  let totalDecompressed = 0
  let count = 0
  while ((m = streamRe.exec(raw)) !== null && count < DOC_NORMALIZER_LIMITS.maxPdfStreams) {
    count++
    const dict = m[1]
    const dataStart = m.index + m[0].length
    const endIdx = raw.indexOf('endstream', dataStart)
    if (endIdx < 0) break
    let dataEnd = endIdx
    if (dataEnd > dataStart && buf[dataEnd - 1] === 0x0a) dataEnd--
    if (dataEnd > dataStart && buf[dataEnd - 1] === 0x0d) dataEnd--
    const slice = buf.subarray(dataStart, dataEnd)
    const isFlate = /\/FlateDecode\b/.test(dict)
    const isImage = /\/Subtype\s*\/Image\b/.test(dict)
    if (isImage) {
      streamRe.lastIndex = endIdx + 9
      continue
    }
    let decoded: Buffer = slice
    if (isFlate) {
      try {
        decoded = inflateSync(slice, { maxOutputLength: DOC_NORMALIZER_LIMITS.maxEntryUncompressedBytes })
      } catch {
        try {
          decoded = inflateRawSync(slice, { maxOutputLength: DOC_NORMALIZER_LIMITS.maxEntryUncompressedBytes })
        } catch {
          streamRe.lastIndex = endIdx + 9
          continue
        }
      }
    }
    totalDecompressed += decoded.length
    if (totalDecompressed > DOC_NORMALIZER_LIMITS.maxTotalUncompressedBytes) break
    const text = decoded.toString('latin1')
    if (text.includes('beginbfchar') || text.includes('beginbfrange')) {
      parseToUnicodeCMap(text, cmap)
    } else if (text.includes('BT') && text.includes('ET')) {
      streams.push(text)
    }
    streamRe.lastIndex = endIdx + 9
  }

  const extracted = streams.map((s) => extractTextFromPdfContent(s, cmap)).filter(Boolean)
  if (extracted.length === 0 && raw.includes('BT') && raw.includes('ET')) {
    const direct = extractTextFromPdfContent(raw, cmap)
    if (direct) extracted.push(direct)
  }
  return boundOutput(extracted.join('\n\n'))
}

// ── HTML / SVG / EML ─────────────────────────────────────────────────────────────────────────────────

function htmlToMarkdown(html: string): string {
  const withoutScripts = html
    .replace(/<!DOCTYPE[^>]*>/gi, '')
    .replace(/<(script|style|noscript|head)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|tr|h[1-6]|li|blockquote)>/gi, '\n\n')
    .replace(/<li\b[^>]*>/gi, '- ')
    .replace(/<h([1-6])\b[^>]*>/gi, (_, n: string) => `${'#'.repeat(Number(n))} `)
  return decodeEntities(withoutScripts.replace(/<[^>]+>/g, ' '))
}

function decodeQuotedPrintable(input: string): string {
  const unfolded = input.replace(/=\r?\n/g, '')
  const bytes: number[] = []
  for (let i = 0; i < unfolded.length; i++) {
    if (unfolded[i] === '=' && /^[0-9a-fA-F]{2}$/.test(unfolded.slice(i + 1, i + 3))) {
      bytes.push(parseInt(unfolded.slice(i + 1, i + 3), 16))
      i += 2
    } else {
      bytes.push(unfolded.charCodeAt(i) & 0xff)
    }
  }
  return Buffer.from(bytes).toString('utf8')
}

function decodeBody(raw: string, encoding: string): string {
  const enc = encoding.trim().toLowerCase()
  if (enc === 'base64') {
    try {
      return Buffer.from(raw.replace(/\s+/g, ''), 'base64').toString('utf8')
    } catch {
      return raw
    }
  }
  if (enc === 'quoted-printable') return decodeQuotedPrintable(raw)
  return raw
}

function normalizeEml(buf: Buffer): DocumentNormalizerResult {
  const raw = buf.toString('utf8')
  const sep = /\r?\n\r?\n/.exec(raw)
  const headerRaw = sep ? raw.slice(0, sep.index) : raw
  const bodyRaw = sep ? raw.slice(sep.index + sep[0].length) : ''
  const unfoldedHeaders = headerRaw.replace(/\r?\n[ \t]+/g, ' ')
  const headers = new Map<string, string>()
  for (const line of unfoldedHeaders.split(/\r?\n/)) {
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    const key = line.slice(0, idx).trim().toLowerCase()
    if (!headers.has(key)) headers.set(key, line.slice(idx + 1).trim())
  }
  const meta: string[] = []
  for (const [label, key] of [
    ['Subject', 'subject'],
    ['From', 'from'],
    ['To', 'to'],
    ['Date', 'date']
  ] as const) {
    const val = headers.get(key)
    if (val) meta.push(`${label}: ${val}`)
  }

  const ct = headers.get('content-type') ?? 'text/plain'
  const boundary = /boundary="?([^";\r\n]+)"?/i.exec(ct)?.[1]
  let textBody = ''
  if (boundary) {
    const parts = bodyRaw.split(`--${boundary}`).slice(1)
    let htmlFallback = ''
    for (const part of parts) {
      if (part.startsWith('--')) break
      const pSep = /\r?\n\r?\n/.exec(part)
      if (!pSep) continue
      const pHead = part.slice(0, pSep.index).toLowerCase()
      const pBody = part.slice(pSep.index + pSep[0].length).trim()
      const pEnc = /content-transfer-encoding:\s*([^\r\n]+)/i.exec(pHead)?.[1] ?? ''
      if (pHead.includes('text/plain') && !textBody) {
        textBody = decodeBody(pBody, pEnc)
      } else if (pHead.includes('text/html') && !htmlFallback) {
        htmlFallback = htmlToMarkdown(decodeBody(pBody, pEnc))
      }
    }
    textBody = textBody || htmlFallback
  } else {
    const enc = headers.get('content-transfer-encoding') ?? ''
    const decoded = decodeBody(bodyRaw, enc)
    textBody = ct.toLowerCase().includes('text/html') ? htmlToMarkdown(decoded) : decoded
  }
  return boundOutput([...meta, textBody].filter(Boolean).join('\n\n'))
}

/** Normalize a supported document buffer offline into bounded UTF-8 Markdown. */
export function normalizeDocumentBuffer(ext: string, data: Buffer): DocumentNormalizerResult {
  const cleanExt = ext.toLowerCase().replace(/^\./, '')
  switch (cleanExt) {
    case 'docx':
      return normalizeDocx(data)
    case 'pptx':
      return normalizePptx(data)
    case 'xlsx':
      return normalizeXlsx(data)
    case 'odt':
    case 'ods':
    case 'odp':
      return normalizeOdf(data)
    case 'pdf':
      return normalizePdf(data)
    case 'eml':
      return normalizeEml(data)
    case 'html':
    case 'htm':
    case 'svg':
      return boundOutput(htmlToMarkdown(data.toString('utf8')))
    default:
      return { ok: false, reason: 'unsupported' }
  }
}
