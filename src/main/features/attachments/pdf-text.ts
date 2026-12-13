/**
 * Pure-Node offline PDF text extractor (balanced stream dicts, string-aware BT..ET, WinAnsi, UTF-16BE, CMap).
 * Split from `document-normalizer.ts` so every module stays focused and well under the 800-line ceiling.
 */
import { inflateSync } from 'node:zlib'

const WIN_ANSI_HIGH: readonly string[] = [
  '€',
  '',
  '‚',
  'ƒ',
  '„',
  '…',
  '†',
  '‡',
  'ˆ',
  '‰',
  'Š',
  '‹',
  'Œ',
  '',
  'Ž',
  '',
  '',
  '‘',
  '’',
  '“',
  '”',
  '•',
  '–',
  '—',
  '˜',
  '™',
  'š',
  '›',
  'œ',
  '',
  'ž',
  'Ÿ'
]

export function decodeWinAnsiBytes(bytes: readonly number[]): string {
  let out = ''
  for (const b of bytes) {
    if (b >= 0x80 && b <= 0x9f) out += WIN_ANSI_HIGH[b - 0x80] ?? ''
    else out += String.fromCharCode(b)
  }
  return out
}

function decodePdfLiteralString(raw: string): string {
  const bytes: number[] = []
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!
    if (ch !== '\\') {
      bytes.push(raw.charCodeAt(i) & 0xff)
      continue
    }
    const next = raw[++i]
    if (next === undefined) break
    if (next === 'n') bytes.push(0x0a)
    else if (next === 'r') bytes.push(0x0d)
    else if (next === 't') bytes.push(0x09)
    else if (next === 'b') bytes.push(0x08)
    else if (next === 'f') bytes.push(0x0c)
    else if (next === '\n' || next === '\r') {
      if (next === '\r' && raw[i + 1] === '\n') i++
    } else if (next >= '0' && next <= '7') {
      let oct = next
      if (raw[i + 1] && raw[i + 1]! >= '0' && raw[i + 1]! <= '7') oct += raw[++i]
      if (raw[i + 1] && raw[i + 1]! >= '0' && raw[i + 1]! <= '7') oct += raw[++i]
      bytes.push(Number.parseInt(oct, 8) & 0xff)
    } else {
      bytes.push(next.charCodeAt(0) & 0xff)
    }
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let out = ''
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode((bytes[i]! << 8) | bytes[i + 1]!)
    }
    return out
  }
  return decodeWinAnsiBytes(bytes)
}

function decodeHexWithCmap(hexRaw: string, cmap: Map<string, string>): string {
  const clean = hexRaw.replace(/\s+/g, '').toUpperCase()
  if (!clean) return ''
  const hex = clean.length % 2 === 1 ? clean + '0' : clean
  if (cmap.size > 0) {
    for (const width of [4, 2]) {
      if (hex.length % width !== 0) continue
      let mapped = ''
      let hits = 0
      for (let i = 0; i < hex.length; i += width) {
        const key = hex.slice(i, i + width)
        const hit = cmap.get(key)
        if (hit !== undefined) {
          mapped += hit
          hits += 1
        } else {
          const cp = Number.parseInt(key, 16)
          mapped += cp >= 0x20 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ''
        }
      }
      if (hits > 0) return mapped
    }
  }
  if (hex.startsWith('FEFF') && hex.length >= 8) {
    let out = ''
    for (let i = 4; i + 4 <= hex.length; i += 4) out += String.fromCharCode(Number.parseInt(hex.slice(i, i + 4), 16))
    return out
  }
  const bytes: number[] = []
  for (let i = 0; i < hex.length; i += 2) bytes.push(Number.parseInt(hex.slice(i, i + 2), 16))
  return decodeWinAnsiBytes(bytes)
}

function hexToUnicode(hex: string): string {
  const clean = hex.replace(/\s+/g, '')
  if (clean.length === 0) return ''
  if (clean.length <= 4) {
    const cp = Number.parseInt(clean, 16)
    return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ''
  }
  let out = ''
  for (let i = 0; i + 4 <= clean.length; i += 4) out += String.fromCharCode(Number.parseInt(clean.slice(i, i + 4), 16))
  return out
}

function parseToUnicodeCmap(text: string, target: Map<string, string>): void {
  const bfcharBlockRe = /beginbfchar([\s\S]*?)endbfchar/g
  let bm: RegExpExecArray | null
  while ((bm = bfcharBlockRe.exec(text)) !== null) {
    const pairRe = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g
    let pm: RegExpExecArray | null
    while ((pm = pairRe.exec(bm[1]!)) !== null) {
      const k = pm[1]!.toUpperCase()
      if (!target.has(k)) target.set(k, hexToUnicode(pm[2]!))
    }
  }
  const bfrangeBlockRe = /beginbfrange([\s\S]*?)endbfrange/g
  while ((bm = bfrangeBlockRe.exec(text)) !== null) {
    const block = bm[1]!
    const arrRe = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*\[([\s\S]*?)\]/g
    let am: RegExpExecArray | null
    while ((am = arrRe.exec(block)) !== null) {
      const start = Number.parseInt(am[1]!, 16)
      const end = Number.parseInt(am[2]!, 16)
      const width = am[1]!.length
      if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || end - start > 512) continue
      const vals = [...am[3]!.matchAll(/<([0-9a-fA-F]+)>/g)].map((x) => hexToUnicode(x[1]!))
      for (let i = 0; i <= end - start && i < vals.length; i++) {
        const key = (start + i).toString(16).toUpperCase().padStart(width, '0')
        if (!target.has(key)) target.set(key, vals[i]!)
      }
    }
    const rangeRe = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g
    let rm: RegExpExecArray | null
    while ((rm = rangeRe.exec(block)) !== null) {
      const start = Number.parseInt(rm[1]!, 16)
      const end = Number.parseInt(rm[2]!, 16)
      const dstBase = Number.parseInt(rm[3]!, 16)
      const width = rm[1]!.length
      if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || end - start > 512) continue
      for (let code = start; code <= end; code++) {
        const cp = dstBase + (code - start)
        if (cp <= 0 || cp > 0x10ffff) continue
        const key = code.toString(16).toUpperCase().padStart(width, '0')
        if (!target.has(key)) target.set(key, String.fromCodePoint(cp))
      }
    }
  }
}

/** String-aware BT..ET tokenizer so uppercase "ET" inside "(CONTRAT ET CONDITIONS)" never truncates text. */
function extractPdfOperators(content: string, cmap: Map<string, string>): string {
  const chunks: string[] = []
  let i = 0
  let inText = false

  const readLiteral = (): string => {
    let raw = ''
    let depth = 1
    i++
    while (i < content.length && depth > 0) {
      const c = content[i]!
      if (c === '\\' && i + 1 < content.length) {
        raw += c + content[i + 1]!
        i += 2
        continue
      }
      if (c === '(') depth++
      else if (c === ')') {
        depth--
        if (depth === 0) {
          i++
          break
        }
      }
      raw += c
      i++
    }
    return decodePdfLiteralString(raw)
  }

  const readHex = (): string => {
    i++
    let hex = ''
    while (i < content.length && content[i] !== '>') hex += content[i++]
    if (content[i] === '>') i++
    return decodeHexWithCmap(hex, cmap)
  }

  let pendingStrings: string[] = []
  while (i < content.length) {
    const ch = content[i]!
    if (ch === '%') {
      while (i < content.length && content[i] !== '\n' && content[i] !== '\r') i++
      continue
    }
    if (ch === '(') {
      const s = readLiteral()
      if (inText) pendingStrings.push(s)
      continue
    }
    if (ch === '<' && content[i + 1] !== '<') {
      const s = readHex()
      if (inText) pendingStrings.push(s)
      continue
    }
    if (ch === '[' && inText) {
      i++
      let arrOut = ''
      while (i < content.length && content[i] !== ']') {
        const c = content[i]!
        if (c === '(') arrOut += readLiteral()
        else if (c === '<' && content[i + 1] !== '<') arrOut += readHex()
        else if (c === '-' || (c >= '0' && c <= '9')) {
          let numStr = c
          i++
          while (i < content.length && /[0-9.]/.test(content[i]!)) numStr += content[i++]
          const kern = Number(numStr)
          if (Number.isFinite(kern) && kern <= -150 && arrOut && !arrOut.endsWith(' ')) arrOut += ' '
        } else {
          i++
        }
      }
      if (content[i] === ']') i++
      if (arrOut) pendingStrings.push(arrOut)
      continue
    }
    if (/[A-Za-z*'"']/.test(ch)) {
      let op = ''
      while (i < content.length && /[A-Za-z0-9*'"']/.test(content[i]!)) op += content[i++]
      if (op === 'BT') {
        inText = true
        pendingStrings = []
      } else if (op === 'ET') {
        inText = false
        pendingStrings = []
        chunks.push('\n')
      } else if (inText) {
        if (op === 'Tj' || op === 'TJ' || op === "'" || op === '"') {
          if (pendingStrings.length > 0) chunks.push(pendingStrings.join(''))
          if (op === "'" || op === '"') chunks.push('\n')
          pendingStrings = []
        } else if (op === 'T*' || op === 'Td' || op === 'TD' || op === 'Tm') {
          chunks.push('\n')
          pendingStrings = []
        }
      }
      continue
    }
    i++
  }

  return chunks
    .join('')
    .replace(/[^\t\n\r\x20-\x7e\u00a0-\uffff]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .trim()
}

function findPrecedingPdfDict(latin: string, streamKeywordIdx: number): string {
  let end = streamKeywordIdx - 1
  while (end >= 0 && /\s/.test(latin[end]!)) end--
  if (end < 1 || latin[end] !== '>' || latin[end - 1] !== '>') return ''
  let depth = 0
  let i = end - 1
  const minIdx = Math.max(0, end - 8192)
  while (i >= minIdx) {
    if (latin[i] === '>' && latin[i + 1] === '>') {
      depth++
      i -= 2
      continue
    }
    if (latin[i] === '<' && latin[i + 1] === '<') {
      depth--
      if (depth === 0) return latin.slice(i, end + 1)
      i -= 2
      continue
    }
    i--
  }
  return ''
}

export function extractPdfText(
  buf: Buffer,
  limits: { maxPdfStreams: number; maxEntryUncompressedBytes: number }
): { ok: true; text: string } | { ok: false; reason: 'invalid-magic' } {
  const head = buf.subarray(0, Math.min(buf.length, 1024)).toString('latin1')
  if (!head.includes('%PDF-')) return { ok: false, reason: 'invalid-magic' }
  const latin = buf.toString('latin1')
  const cmap = new Map<string, string>()
  const decodedStreams: string[] = []
  const streamRe = /\bstream(?:\r\n|\n|\r)/g
  let m: RegExpExecArray | null
  let nonImageStreams = 0

  while ((m = streamRe.exec(latin)) !== null) {
    const dict = findPrecedingPdfDict(latin, m.index)
    const startIdx = m.index + m[0].length
    const endIdx = latin.indexOf('endstream', startIdx)
    if (endIdx < 0) break
    streamRe.lastIndex = endIdx + 9

    if (/\/Subtype\s*\/Image\b/i.test(dict)) continue
    if (++nonImageStreams > limits.maxPdfStreams) break

    let rawSlice = buf.subarray(startIdx, endIdx)
    while (rawSlice.length > 0 && (rawSlice[rawSlice.length - 1] === 0x0a || rawSlice[rawSlice.length - 1] === 0x0d)) {
      rawSlice = rawSlice.subarray(0, rawSlice.length - 1)
    }

    const hasFlate = /\/Filter\s*(?:\[\s*)?\/FlateDecode\b/i.test(dict)
    const hasOtherFilter = /\/Filter\s*\[[^\]]*\/(ASCII85Decode|ASCIIHexDecode|LZWDecode|DCTDecode|JPXDecode)/i.test(
      dict
    )
    if (hasOtherFilter) continue

    let streamText = ''
    if (hasFlate) {
      try {
        streamText = inflateSync(rawSlice, { maxOutputLength: limits.maxEntryUncompressedBytes }).toString('latin1')
      } catch {
        continue
      }
    } else {
      streamText = rawSlice.toString('latin1')
    }

    if (streamText.includes('beginbfchar') || streamText.includes('beginbfrange')) {
      parseToUnicodeCmap(streamText, cmap)
    } else if (streamText.includes('BT') && (streamText.includes('Tj') || streamText.includes('TJ'))) {
      decodedStreams.push(streamText)
    }
  }

  const out: string[] = []
  for (const s of decodedStreams) {
    const text = extractPdfOperators(s, cmap)
    if (text) out.push(text)
  }
  return { ok: true, text: out.join('\n\n') }
}
