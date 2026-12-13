/**
 * Pure-Node offline document normalizer (zero external dependencies, 100% offline).
 * Converts binary office/document formats (.pdf, .docx, .pptx, .xlsx, .odt, .ods, .odp, .eml, .html, .htm, .svg)
 * into clean, bounded Markdown so existing text attachment pipelines work identically across macOS and Windows.
 */
import { inflateRawSync } from 'node:zlib'
import { decodeWinAnsiBytes, extractPdfText } from './pdf-text'

export const DOC_NORMALIZER_LIMITS = {
  maxZipEntries: 4_096,
  maxEntryUncompressedBytes: 16 * 1024 * 1024,
  maxTotalUncompressedBytes: 32 * 1024 * 1024,
  maxZipExpansionRatio: 400,
  maxTableCells: 10_000,
  maxPdfStreams: 512,
  maxOutputChars: 120_000
} as const

export type DocumentNormalizerResult =
  | { ok: true; markdown: string; truncated: boolean }
  | { ok: false; reason: 'invalid-magic' | 'zip-limit' | 'empty-content' | 'unsupported' }

const XML_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  euro: '€',
  copy: '©',
  reg: '®',
  trade: '™',
  bull: '•',
  hellip: '…',
  mdash: '-',
  ndash: '-',
  lsquo: "'",
  rsquo: "'",
  ldquo: '"',
  rdquo: '"',
  laquo: '«',
  raquo: '»',
  eacute: 'é',
  egrave: 'è',
  ecirc: 'ê',
  euml: 'ë',
  agrave: 'à',
  acirc: 'â',
  ccedil: 'ç',
  icirc: 'î',
  iuml: 'ï',
  ocirc: 'ô',
  ugrave: 'ù',
  ucirc: 'û',
  oelig: 'œ',
  Eacute: 'É',
  Egrave: 'È',
  Agrave: 'À',
  Ccedil: 'Ç'
}

function decodeEntities(raw: string): string {
  return raw.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, body: string) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const cp = Number.parseInt(body.slice(2), 16)
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ''
    }
    if (body.startsWith('#')) {
      const cp = Number.parseInt(body.slice(1), 10)
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ''
    }
    return XML_ENTITIES[body] ?? full
  })
}

function stripTags(xml: string): string {
  return decodeEntities(xml.replace(/<[^>]+>/g, ''))
}

function normalizeWhitespace(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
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
  return {
    ok: true,
    markdown: clean.slice(0, DOC_NORMALIZER_LIMITS.maxOutputChars - suffix.length).trimEnd() + suffix,
    truncated: true
  }
}

// ── Bounded ZIP reader (OOXML + ODF) ─────────────────────────────────────────────────────────────────

function normalizeZipPath(name: string): string {
  return name.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase()
}

function readZipEntries(
  buf: Buffer,
  wanted: (normName: string) => boolean
): { ok: true; entries: Map<string, Buffer> } | { ok: false; reason: 'invalid-magic' | 'zip-limit' } {
  if (buf.length < 22 || buf[0] !== 0x50 || buf[1] !== 0x4b || (buf[2] !== 0x03 && buf[2] !== 0x05)) {
    return { ok: false, reason: 'invalid-magic' }
  }
  const minOff = Math.max(0, buf.length - 65_557)
  let eocd = -1
  for (let i = buf.length - 22; i >= minOff; i--) {
    if (buf[i] === 0x50 && buf[i + 1] === 0x4b && buf[i + 2] === 0x05 && buf[i + 3] === 0x06) {
      eocd = i
      break
    }
  }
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
    if (cursor + 46 > buf.length || buf.readUInt32LE(cursor) !== 0x02014b50) {
      return { ok: false, reason: 'invalid-magic' }
    }
    const method = buf.readUInt16LE(cursor + 10)
    const compressedSize = buf.readUInt32LE(cursor + 20)
    const uncompressedSize = buf.readUInt32LE(cursor + 24)
    const nameLen = buf.readUInt16LE(cursor + 28)
    const extraLen = buf.readUInt16LE(cursor + 30)
    const commentLen = buf.readUInt16LE(cursor + 32)
    const localOffset = buf.readUInt32LE(cursor + 42)
    if (cursor + 46 + nameLen > buf.length) return { ok: false, reason: 'invalid-magic' }
    const normName = normalizeZipPath(buf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8'))
    cursor += 46 + nameLen + extraLen + commentLen

    // Skip unneeded XML/media entries BEFORE enforcing ratio/decompression limits.
    if (!wanted(normName)) continue
    if (uncompressedSize > DOC_NORMALIZER_LIMITS.maxEntryUncompressedBytes) return { ok: false, reason: 'zip-limit' }
    if (compressedSize > 0 && uncompressedSize / compressedSize > DOC_NORMALIZER_LIMITS.maxZipExpansionRatio) {
      return { ok: false, reason: 'zip-limit' }
    }
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) {
      return { ok: false, reason: 'invalid-magic' }
    }
    const localNameLen = buf.readUInt16LE(localOffset + 26)
    const localExtraLen = buf.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + localNameLen + localExtraLen
    const dataEnd = dataStart + compressedSize
    if (dataEnd > buf.length) return { ok: false, reason: 'invalid-magic' }

    const rawSlice = buf.subarray(dataStart, dataEnd)
    let out: Buffer
    if (method === 0) {
      out = Buffer.from(rawSlice)
    } else if (method === 8) {
      try {
        out = inflateRawSync(rawSlice, { maxOutputLength: DOC_NORMALIZER_LIMITS.maxEntryUncompressedBytes })
      } catch {
        return { ok: false, reason: 'zip-limit' }
      }
    } else {
      continue
    }
    if (compressedSize > 0 && out.length / compressedSize > DOC_NORMALIZER_LIMITS.maxZipExpansionRatio) {
      return { ok: false, reason: 'zip-limit' }
    }
    totalUncompressed += out.length
    if (totalUncompressed > DOC_NORMALIZER_LIMITS.maxTotalUncompressedBytes) return { ok: false, reason: 'zip-limit' }
    entries.set(normName, out)
  }
  return { ok: true, entries }
}

function parseRelsMap(xml: string, baseDir: string): Map<string, string> {
  const map = new Map<string, string>()
  const re = /<Relationship\b([^>]*)\/?>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(xml)) !== null) {
    const attrs = m[1] ?? ''
    const id = /\bId="([^"]+)"/i.exec(attrs)?.[1]
    const target = /\bTarget="([^"]+)"/i.exec(attrs)?.[1]
    if (!id || !target) continue
    const cleanTarget = target.replace(/\\/g, '/')
    let resolved: string
    if (cleanTarget.startsWith('/')) {
      resolved = cleanTarget.slice(1)
    } else {
      const parts = `${baseDir}${cleanTarget}`.split('/')
      const stack: string[] = []
      for (const seg of parts) {
        if (!seg || seg === '.') continue
        if (seg === '..') stack.pop()
        else stack.push(seg)
      }
      resolved = stack.join('/')
    }
    map.set(id, resolved.toLowerCase())
  }
  return map
}

function renderMarkdownTable(rows: string[][]): string {
  if (rows.length === 0) return ''
  const colCount = Math.min(64, Math.max(...rows.map((r) => r.length)))
  if (colCount === 0) return ''
  const pad = (r: string[]): string[] => Array.from({ length: colCount }, (_, i) => (r[i] ?? '').replace(/\|/g, '\\|'))
  const head = pad(rows[0]!)
  const lines = [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`]
  for (let i = 1; i < rows.length; i++) lines.push(`| ${pad(rows[i]!).join(' | ')} |`)
  return lines.join('\n')
}

// ── OOXML: DOCX / PPTX / XLSX ────────────────────────────────────────────────────────────────────────

function extractWordRuns(pXml: string): string {
  const tokenRe = /<w:t(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/w:t>|<w:(tab|br|cr)\b[^>]*\/?>/gi
  const parts: string[] = []
  let m: RegExpExecArray | null
  while ((m = tokenRe.exec(pXml)) !== null) {
    if (m[2]) {
      parts.push(m[2].toLowerCase() === 'tab' ? '\t' : '\n')
    } else if (m[1] !== undefined) {
      parts.push(decodeEntities(m[1]))
    }
  }
  return parts
    .join('')
    .replace(/[ \t]+\n/g, '\n')
    .trim()
}

function renderDocxXmlFragment(xml: string): string[] {
  const blocks: string[] = []
  // Match non-self-closing <w:tbl> or <w:p> so empty <w:p/> never swallows a following table.
  const blockRe = /<w:tbl(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/w:tbl>|<w:p(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/w:p>/gi
  let cellCount = 0
  let m: RegExpExecArray | null
  while ((m = blockRe.exec(xml)) !== null) {
    if (m[1] !== undefined) {
      const rows: string[][] = []
      const rowRe = /<w:tr(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/w:tr>/gi
      let rm: RegExpExecArray | null
      while ((rm = rowRe.exec(m[1])) !== null) {
        const cells: string[] = []
        const cellRe = /<w:tc(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/w:tc>/gi
        let cm: RegExpExecArray | null
        while ((cm = cellRe.exec(rm[1]!)) !== null) {
          if (++cellCount > DOC_NORMALIZER_LIMITS.maxTableCells) break
          const pTexts: string[] = []
          const pRe = /<w:p(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/w:p>/gi
          let pm: RegExpExecArray | null
          while ((pm = pRe.exec(cm[1]!)) !== null) {
            const t = extractWordRuns(pm[1]!)
            if (t) pTexts.push(t)
          }
          cells.push(pTexts.join(' ').replace(/\s+/g, ' ').trim())
        }
        if (cells.some(Boolean)) rows.push(cells)
        if (cellCount > DOC_NORMALIZER_LIMITS.maxTableCells) break
      }
      const md = renderMarkdownTable(rows)
      if (md) blocks.push(md)
    } else if (m[2] !== undefined) {
      const pXml = m[2]
      const text = extractWordRuns(pXml)
      if (!text) continue
      const styleMatch = /<w:pStyle[^>]*w:val="([^"]+)"/i.exec(pXml)
      const style = styleMatch?.[1] ?? ''
      const headingLevel = /^Heading([1-6])$/i.exec(style)?.[1]
      if (headingLevel) blocks.push(`${'#'.repeat(Number(headingLevel))} ${text}`)
      else if (/^Title$/i.test(style)) blocks.push(`# ${text}`)
      else if (/<w:numPr\b/i.test(pXml)) blocks.push(`- ${text}`)
      else blocks.push(text)
    }
  }
  return blocks
}

function normalizeDocx(buf: Buffer): DocumentNormalizerResult {
  const zip = readZipEntries(
    buf,
    (name) => name === 'word/document.xml' || /^word\/(header\d+|footer\d+|footnotes)\.xml$/.test(name)
  )
  if (!zip.ok) return zip
  const docXml = zip.entries.get('word/document.xml')?.toString('utf8')
  if (!docXml) return { ok: false, reason: 'invalid-magic' }
  const blocks: string[] = []
  const headers = [...zip.entries.keys()].filter((k) => /^word\/header\d+\.xml$/.test(k)).sort()
  for (const h of headers) blocks.push(...renderDocxXmlFragment(zip.entries.get(h)!.toString('utf8')))
  blocks.push(...renderDocxXmlFragment(docXml))
  const footnotes = zip.entries.get('word/footnotes.xml')?.toString('utf8')
  if (footnotes) blocks.push(...renderDocxXmlFragment(footnotes))
  const footers = [...zip.entries.keys()].filter((k) => /^word\/footer\d+\.xml$/.test(k)).sort()
  for (const f of footers) blocks.push(...renderDocxXmlFragment(zip.entries.get(f)!.toString('utf8')))
  return boundOutput(blocks.join('\n\n'))
}

function extractDrawingText(xml: string): string {
  const lines: string[] = []
  const pRe = /<a:p(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/a:p>/gi
  let pm: RegExpExecArray | null
  while ((pm = pRe.exec(xml)) !== null) {
    const tokenRe = /<a:t(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/a:t>|<a:br\b[^>]*\/?>/gi
    const parts: string[] = []
    let tm: RegExpExecArray | null
    while ((tm = tokenRe.exec(pm[1]!)) !== null) {
      parts.push(tm[1] !== undefined ? decodeEntities(tm[1]) : '\n')
    }
    const line = parts
      .join('')
      .replace(/[ \t]+\n/g, '\n')
      .trim()
    if (line) lines.push(line)
  }
  return lines.join('\n')
}

function normalizePptx(buf: Buffer): DocumentNormalizerResult {
  const zip = readZipEntries(
    buf,
    (name) =>
      name === 'ppt/presentation.xml' ||
      name === 'ppt/_rels/presentation.xml.rels' ||
      /^ppt\/slides\/slide\d+\.xml$/.test(name) ||
      /^ppt\/slides\/_rels\/slide\d+\.xml\.rels$/.test(name) ||
      /^ppt\/notesslides\/notesslide\d+\.xml$/.test(name)
  )
  if (!zip.ok) return zip

  // Honor true slide ordering from ppt/presentation.xml + rels when present.
  let slideOrder: string[] = []
  const presXml = zip.entries.get('ppt/presentation.xml')?.toString('utf8')
  const presRelsXml = zip.entries.get('ppt/_rels/presentation.xml.rels')?.toString('utf8')
  if (presXml && presRelsXml) {
    const rels = parseRelsMap(presRelsXml, 'ppt/')
    const idRe = /<p:sldId\b[^>]*r:id="([^"]+)"/gi
    let m: RegExpExecArray | null
    while ((m = idRe.exec(presXml)) !== null) {
      const target = rels.get(m[1]!)
      if (target && zip.entries.has(target)) slideOrder.push(target)
    }
  }
  if (slideOrder.length === 0) {
    slideOrder = [...zip.entries.keys()]
      .filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
      .sort((a, b) => Number(a.match(/slide(\d+)/)?.[1] ?? 0) - Number(b.match(/slide(\d+)/)?.[1] ?? 0))
  }
  if (slideOrder.length === 0) return { ok: false, reason: 'invalid-magic' }

  const out: string[] = []
  for (let i = 0; i < slideOrder.length; i++) {
    const slidePath = slideOrder[i]!
    const slideNum = slidePath.match(/slide(\d+)\.xml$/)?.[1]
    const body = extractDrawingText(zip.entries.get(slidePath)!.toString('utf8'))
    // Resolve speaker notes via slide rels first, falling back to notesSlideN.xml.
    let notesPath: string | undefined
    const slideRels = slideNum
      ? zip.entries.get(`ppt/slides/_rels/slide${slideNum}.xml.rels`)?.toString('utf8')
      : undefined
    if (slideRels) {
      const rels = parseRelsMap(slideRels, 'ppt/slides/')
      notesPath = [...rels.values()].find((v) => /notesslide\d+\.xml$/.test(v) && zip.entries.has(v))
    }
    if (!notesPath && slideNum) {
      const fallback = `ppt/notesslides/notesslide${slideNum}.xml`
      if (zip.entries.has(fallback)) notesPath = fallback
    }
    const notesText = notesPath ? extractDrawingText(zip.entries.get(notesPath)!.toString('utf8')) : ''
    if (!body && !notesText) continue
    out.push(`## Slide ${i + 1}\n${body}${notesText ? `\n\nNotes: ${notesText}` : ''}`)
  }
  return boundOutput(out.join('\n\n'))
}

function colLettersToIndex(letters: string): number {
  let idx = 0
  for (let i = 0; i < letters.length; i++) idx = idx * 26 + (letters.charCodeAt(i) - 64)
  return Math.max(0, idx - 1)
}

function parseSharedStrings(xml: string): string[] {
  const out: string[] = []
  const siRe = /<si(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/si>/gi
  let m: RegExpExecArray | null
  while ((m = siRe.exec(xml)) !== null) {
    // Strip phonetic guide runs (<rPh>...</rPh>) so CJK/ruby text does not duplicate characters.
    const cleanSi = m[1]!.replace(/<rPh\b[^>]*>[\s\S]*?<\/rPh>/gi, '')
    const parts: string[] = []
    const tRe = /<t(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/t>/gi
    let tm: RegExpExecArray | null
    while ((tm = tRe.exec(cleanSi)) !== null) parts.push(decodeEntities(tm[1]!))
    out.push(parts.join(''))
  }
  return out
}

function normalizeXlsx(buf: Buffer): DocumentNormalizerResult {
  const zip = readZipEntries(
    buf,
    (name) =>
      name === 'xl/workbook.xml' ||
      name === 'xl/_rels/workbook.xml.rels' ||
      name === 'xl/sharedstrings.xml' ||
      /^xl\/worksheets\/sheet\d+\.xml$/.test(name)
  )
  if (!zip.ok) return zip
  const shared = zip.entries.has('xl/sharedstrings.xml')
    ? parseSharedStrings(zip.entries.get('xl/sharedstrings.xml')!.toString('utf8'))
    : []

  const sheets: Array<{ name: string; path: string }> = []
  const wbXml = zip.entries.get('xl/workbook.xml')?.toString('utf8') ?? ''
  const wbRelsXml = zip.entries.get('xl/_rels/workbook.xml.rels')?.toString('utf8')
  const wbRels = wbRelsXml ? parseRelsMap(wbRelsXml, 'xl/') : null
  const sheetTagRe = /<sheet\b([^>]*)\/?>/gi
  let sm: RegExpExecArray | null
  let fallbackIdx = 1
  while ((sm = sheetTagRe.exec(wbXml)) !== null) {
    const attrs = sm[1] ?? ''
    const name = decodeEntities(/\bname="([^"]+)"/i.exec(attrs)?.[1] ?? `Sheet ${fallbackIdx}`)
    const rid = /\br:id="([^"]+)"/i.exec(attrs)?.[1]
    const relTarget = rid && wbRels ? wbRels.get(rid) : undefined
    const path = relTarget && zip.entries.has(relTarget) ? relTarget : `xl/worksheets/sheet${fallbackIdx}.xml`
    if (zip.entries.has(path)) sheets.push({ name, path })
    fallbackIdx += 1
  }
  if (sheets.length === 0) {
    const sorted = [...zip.entries.keys()]
      .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k))
      .sort((a, b) => Number(a.match(/sheet(\d+)/)?.[1] ?? 0) - Number(b.match(/sheet(\d+)/)?.[1] ?? 0))
    sorted.forEach((path, i) => sheets.push({ name: `Sheet ${i + 1}`, path }))
  }
  if (sheets.length === 0) return { ok: false, reason: 'invalid-magic' }

  const out: string[] = []
  let totalCells = 0
  for (const sheet of sheets) {
    const xml = zip.entries.get(sheet.path)!.toString('utf8')
    const rows: string[][] = []
    const rowRe = /<row(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/row>/gi
    let rm: RegExpExecArray | null
    while ((rm = rowRe.exec(xml)) !== null) {
      const row: string[] = []
      // Forbid trailing `/` before `>` so empty self-closing cells `<c r="A2" s="1"/>` never swallow the next cell.
      const cellRe = /<c\b([^>]*?)(?<!\/)>([\s\S]*?)<\/c>/gi
      let cm: RegExpExecArray | null
      while ((cm = cellRe.exec(rm[1]!)) !== null) {
        if (++totalCells > DOC_NORMALIZER_LIMITS.maxTableCells) break
        const attrs = cm[1] ?? ''
        const inner = cm[2] ?? ''
        const refMatch = /\br="([A-Z]+)\d+"/i.exec(attrs)
        const typeMatch = /\bt="([^"]+)"/i.exec(attrs)
        const colIdx = refMatch ? colLettersToIndex(refMatch[1]!.toUpperCase()) : row.length
        const vMatch = /<v(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/v>/i.exec(inner)
        let val = ''
        if (typeMatch?.[1] === 's' && vMatch) {
          val = shared[Number(vMatch[1])] ?? ''
        } else if (typeMatch?.[1] === 'b' && vMatch) {
          val = vMatch[1]!.trim() === '1' ? 'TRUE' : 'FALSE'
        } else if (typeMatch?.[1] === 'inlineStr') {
          const tParts: string[] = []
          const tRe = /<t(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/t>/gi
          let tm: RegExpExecArray | null
          while ((tm = tRe.exec(inner)) !== null) tParts.push(decodeEntities(tm[1]!))
          val = tParts.join('')
        } else if (vMatch) {
          val = decodeEntities(vMatch[1]!)
        }
        if (colIdx < 256) {
          while (row.length <= colIdx) row.push('')
          row[colIdx] = val.replace(/\s+/g, ' ').trim()
        }
      }
      if (row.some(Boolean)) rows.push(row)
      if (totalCells > DOC_NORMALIZER_LIMITS.maxTableCells) break
    }
    const md = renderMarkdownTable(rows)
    if (md) out.push(`## ${sheet.name}\n\n${md}`)
  }
  return boundOutput(out.join('\n\n'))
}

// ── OpenDocument (ODT / ODS / ODP) ───────────────────────────────────────────────────────────────────

function normalizeOdf(buf: Buffer, ext: string): DocumentNormalizerResult {
  const zip = readZipEntries(buf, (name) => name === 'content.xml')
  if (!zip.ok) return zip
  const xml = zip.entries.get('content.xml')?.toString('utf8')
  if (!xml) return { ok: false, reason: 'invalid-magic' }
  if (ext === 'ods') {
    const sheets: string[] = []
    const tableRe = /<table:table\b([^>]*?)(?<!\/)>([\s\S]*?)<\/table:table>/gi
    let tm: RegExpExecArray | null
    let cells = 0
    while ((tm = tableRe.exec(xml)) !== null) {
      const name = decodeEntities(/table:name="([^"]+)"/i.exec(tm[1]!)?.[1] ?? `Sheet ${sheets.length + 1}`)
      const rows: string[][] = []
      const rowRe = /<table:table-row(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/table:table-row>/gi
      let rm: RegExpExecArray | null
      while ((rm = rowRe.exec(tm[2]!)) !== null) {
        const row: string[] = []
        const cellRe = /<table:table-cell(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/table:table-cell>/gi
        let cm: RegExpExecArray | null
        while ((cm = cellRe.exec(rm[1]!)) !== null) {
          if (++cells > DOC_NORMALIZER_LIMITS.maxTableCells) break
          row.push(stripTags(cm[1]!).replace(/\s+/g, ' ').trim())
        }
        if (row.some(Boolean)) rows.push(row)
        if (cells > DOC_NORMALIZER_LIMITS.maxTableCells) break
      }
      const md = renderMarkdownTable(rows)
      if (md) sheets.push(`## ${name}\n\n${md}`)
    }
    return boundOutput(sheets.join('\n\n'))
  }
  const blocks: string[] = []
  const re = /<text:(h|p)\b([^>]*?)(?<!\/)>([\s\S]*?)<\/text:\1>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(xml)) !== null) {
    const text = stripTags(m[3]!).replace(/\s+/g, ' ').trim()
    if (!text) continue
    if (m[1] === 'h') {
      const level = Math.min(6, Math.max(1, Number(/text:outline-level="(\d+)"/i.exec(m[2]!)?.[1] ?? 1)))
      blocks.push(`${'#'.repeat(level)} ${text}`)
    } else {
      blocks.push(text)
    }
  }
  return boundOutput(blocks.join('\n\n'))
}

// ── PDF text extractor (delegated to pdf-text.ts) ────────────────────────────────────────────────────

function normalizePdf(buf: Buffer): DocumentNormalizerResult {
  const res = extractPdfText(buf, DOC_NORMALIZER_LIMITS)
  if (!res.ok) return res
  return boundOutput(res.text)
}

// ── HTML / SVG / EML ─────────────────────────────────────────────────────────────────────────────────

function normalizeHtmlText(raw: string): string {
  return decodeEntities(
    raw
      .replace(/<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(
        /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi,
        (_, lvl: string, body: string) => `\n\n${'#'.repeat(Number(lvl))} ${stripTags(body).trim()}\n\n`
      )
      .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_, body: string) => `\n- ${stripTags(body).trim()}`)
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|section|article|tr|blockquote|header|footer|pre)>/gi, '\n\n')
      .replace(/<t[dh]\b[^>]*>/gi, ' | ')
      .replace(/<[^>]+>/g, ' ')
  )
}

function decodeCharsetBuffer(buf: Buffer, charset: string): string {
  const norm = charset
    .trim()
    .toLowerCase()
    .replace(/^["']|["']$/g, '')
  if (norm === 'iso-8859-1' || norm === 'latin1' || norm === 'windows-1252' || norm === 'cp1252') {
    return decodeWinAnsiBytes([...buf])
  }
  return buf.toString('utf8')
}

function decodeQuotedPrintableBytes(rawLatin1: string): Buffer {
  const unfolded = rawLatin1.replace(/=\r?\n/g, '')
  const bytes: number[] = []
  for (let i = 0; i < unfolded.length; i++) {
    if (unfolded[i] === '=' && /^[0-9a-fA-F]{2}$/.test(unfolded.slice(i + 1, i + 3))) {
      bytes.push(Number.parseInt(unfolded.slice(i + 1, i + 3), 16))
      i += 2
    } else {
      bytes.push(unfolded.charCodeAt(i) & 0xff)
    }
  }
  return Buffer.from(bytes)
}

function decodeRfc2047Header(value: string): string {
  return value.replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g, (_, charset: string, enc: string, payload: string) => {
    try {
      const rawBuf =
        enc.toUpperCase() === 'B'
          ? Buffer.from(payload, 'base64')
          : decodeQuotedPrintableBytes(payload.replace(/_/g, ' '))
      return decodeCharsetBuffer(rawBuf, charset)
    } catch {
      return payload
    }
  })
}

function decodeMimeBody(headersLower: string, bodyLatin1: string): string {
  const charset = /charset=([^\s;]+)/i.exec(headersLower)?.[1] ?? 'utf-8'
  const encMatch = /content-transfer-encoding:\s*([^\s;]+)/i.exec(headersLower)
  const enc = encMatch?.[1]?.toLowerCase() ?? '7bit'
  if (enc === 'base64') {
    try {
      return decodeCharsetBuffer(Buffer.from(bodyLatin1.replace(/\s+/g, ''), 'base64'), charset)
    } catch {
      return bodyLatin1
    }
  }
  if (enc === 'quoted-printable') {
    return decodeCharsetBuffer(decodeQuotedPrintableBytes(bodyLatin1), charset)
  }
  return decodeCharsetBuffer(Buffer.from(bodyLatin1, 'latin1'), charset)
}

function extractMimeLeafText(headersLower: string, bodyLatin1: string, depth = 0): { plain: string; html: string } {
  if (depth > 6) return { plain: '', html: '' }
  const boundaryMatch = /boundary=(?:"([^"]+)"|([^\s;]+))/i.exec(headersLower)
  if (boundaryMatch && /multipart\//i.test(headersLower)) {
    const boundary = boundaryMatch[1] ?? boundaryMatch[2]!
    const parts = bodyLatin1.split(`--${boundary}`)
    let plain = ''
    let html = ''
    for (const part of parts) {
      if (!part.trim() || part.trimStart().startsWith('--')) continue
      const pSplit = part.match(/\r?\n\r?\n/)
      if (!pSplit || pSplit.index === undefined) continue
      const pHeadLower = part.slice(0, pSplit.index).toLowerCase()
      const pBody = part.slice(pSplit.index + pSplit[0].length)
      if (/content-disposition:\s*attachment/i.test(pHeadLower)) continue
      const sub = extractMimeLeafText(pHeadLower, pBody, depth + 1)
      if (!plain && sub.plain) plain = sub.plain
      if (!html && sub.html) html = sub.html
    }
    return { plain, html }
  }
  if (/content-type:\s*text\/html/i.test(headersLower)) {
    return { plain: '', html: normalizeHtmlText(decodeMimeBody(headersLower, bodyLatin1)) }
  }
  if (!/content-type:/i.test(headersLower) || /content-type:\s*text\/plain/i.test(headersLower)) {
    return { plain: decodeMimeBody(headersLower, bodyLatin1), html: '' }
  }
  return { plain: '', html: '' }
}

function normalizeEml(buf: Buffer): DocumentNormalizerResult {
  const raw = buf.toString('latin1')
  const split = raw.match(/\r?\n\r?\n/)
  const headerRaw = split ? raw.slice(0, split.index) : raw
  const bodyRaw = split ? raw.slice((split.index ?? 0) + split[0].length) : ''
  const unfoldedHeaders = headerRaw.replace(/\r?\n[ \t]+/g, ' ')
  const wantedHeaders = ['from', 'to', 'cc', 'date', 'subject']
  const headerLines: string[] = []
  for (const line of unfoldedHeaders.split(/\r?\n/)) {
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    const key = line.slice(0, idx).trim().toLowerCase()
    if (wantedHeaders.includes(key)) {
      headerLines.push(`${key[0]!.toUpperCase()}${key.slice(1)}: ${decodeRfc2047Header(line.slice(idx + 1).trim())}`)
    }
  }
  const { plain, html } = extractMimeLeafText(unfoldedHeaders.toLowerCase(), bodyRaw)
  const content = (plain || html).trim()
  return boundOutput([...headerLines, content ? `\n${content}` : ''].join('\n'))
}

function normalizeSvg(buf: Buffer): DocumentNormalizerResult {
  const xml = buf.toString('utf8')
  const parts: string[] = []
  const re = /<(title|desc|text|tspan)\b[^>]*>([\s\S]*?)<\/\1>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(xml)) !== null) {
    const t = stripTags(m[2]!).replace(/\s+/g, ' ').trim()
    if (t) parts.push(t)
  }
  return boundOutput(parts.join('\n'))
}

/** Normalizes a binary/markup document buffer into bounded UTF-8 Markdown completely offline. */
export function normalizeDocumentBuffer(extWithOrWithoutDot: string, buf: Buffer): DocumentNormalizerResult {
  const ext = extWithOrWithoutDot.replace(/^\./, '').toLowerCase()
  if (ext === 'docx') return normalizeDocx(buf)
  if (ext === 'pptx') return normalizePptx(buf)
  if (ext === 'xlsx') return normalizeXlsx(buf)
  if (ext === 'odt' || ext === 'ods' || ext === 'odp') return normalizeOdf(buf, ext)
  if (ext === 'pdf') return normalizePdf(buf)
  if (ext === 'eml') return normalizeEml(buf)
  if (ext === 'html' || ext === 'htm') return boundOutput(normalizeHtmlText(buf.toString('utf8')))
  if (ext === 'svg') return normalizeSvg(buf)
  return { ok: false, reason: 'unsupported' }
}
