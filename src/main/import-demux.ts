/**
 * Import demuxer (MEETINGS-FR-26): reads the audio track of an imported recording so the hidden decoder window can
 * decode it with WebCodecs, one acknowledged batch at a time. Main owns the file (random access, the renderer never
 * sees a path); the window only ever holds one batch of encoded packets.
 *
 * Streams: MP4/M4A/MOV (AAC, MP3 or Opus track), MP3 (MPEG-1/2/2.5 layer III) and WAV (integer or float PCM).
 * Anything else (fragmented MP4, WebM, Ogg, FLAC, RF64, PCM inside MOV) returns null and takes the whole-file
 * Chromium decoder instead.
 */
import { open } from 'node:fs/promises'

export interface ByteSource {
  readonly size: number
  read(offset: number, length: number): Promise<Uint8Array>
}

export type ImportAudioConfig =
  | {
      kind: 'encoded'
      codec: string
      sampleRate: number
      numberOfChannels: number
      description?: Uint8Array
      durationSec: number | null
    }
  | {
      kind: 'pcm'
      sampleFormat: 'u8' | 's16' | 's24' | 's32' | 'f32'
      sampleRate: number
      numberOfChannels: number
      durationSec: number | null
    }

export interface ImportPacket {
  data: Uint8Array
  /** Presentation time of the packet's first sample, in microseconds. */
  timestampUs: number
  durationUs: number
}

export interface ImportAudioStream {
  config: ImportAudioConfig
  /** Packets in decode order, grouped into batches of at most `maxBatchBytes` (one oversized packet stands alone). */
  batches(maxBatchBytes: number): AsyncGenerator<ImportPacket[]>
}

const MAX_MOOV_BYTES = 64 * 1024 * 1024
const READ_BLOCK = 1024 * 1024

export async function openImportAudioStream(source: ByteSource): Promise<ImportAudioStream | null> {
  if (source.size < 12) return null
  const head = await source.read(0, Math.min(source.size, 16))
  if (ascii(head, 4, 4) === 'ftyp' || ascii(head, 4, 4) === 'moov' || ascii(head, 4, 4) === 'wide') {
    return openMp4(source)
  }
  if (ascii(head, 0, 4) === 'RIFF' && ascii(head, 8, 4) === 'WAVE') return openWav(source)
  return openMp3(source)
}

/** A file-backed ByteSource; the caller closes it. */
export async function openFileByteSource(path: string): Promise<ByteSource & { close(): Promise<void> }> {
  const handle = await open(path, 'r')
  const { size } = await handle.stat()
  return {
    size,
    async read(offset: number, length: number): Promise<Uint8Array> {
      const want = Math.max(0, Math.min(length, size - offset))
      const buffer = new Uint8Array(want)
      let done = 0
      while (done < want) {
        const { bytesRead } = await handle.read(buffer, done, want - done, offset + done)
        if (bytesRead === 0) break
        done += bytesRead
      }
      return done === want ? buffer : buffer.subarray(0, done)
    },
    close: () => handle.close()
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Byte helpers

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  let out = ''
  for (let i = offset; i < offset + length && i < bytes.length; i++) out += String.fromCharCode(bytes[i])
  return out
}

function u16(b: Uint8Array, o: number): number {
  return (b[o] << 8) | b[o + 1]
}

function u32(b: Uint8Array, o: number): number {
  return ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3]
}

function u64(b: Uint8Array, o: number): number {
  return u32(b, o) * 0x1_0000_0000 + u32(b, o + 4)
}

function le16(b: Uint8Array, o: number): number {
  return b[o] | (b[o + 1] << 8)
}

function le32(b: Uint8Array, o: number): number {
  return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + ((b[o + 3] << 24) >>> 0)
}

async function* group(packets: AsyncIterable<ImportPacket>, maxBatchBytes: number): AsyncGenerator<ImportPacket[]> {
  let batch: ImportPacket[] = []
  let bytes = 0
  for await (const packet of packets) {
    if (batch.length && bytes + packet.data.byteLength > maxBatchBytes) {
      yield batch
      batch = []
      bytes = 0
    }
    batch.push(packet)
    bytes += packet.data.byteLength
  }
  if (batch.length) yield batch
}

// ---------------------------------------------------------------------------------------------------------------
// MP4 / M4A / MOV (ISO BMFF and QuickTime)

interface Box {
  type: string
  /** Offset of the payload (after the header) within the buffer or file. */
  start: number
  /** Offset just past the box. */
  end: number
}

function childBoxes(buf: Uint8Array, from: number, to: number): Box[] {
  const boxes: Box[] = []
  let offset = from
  while (offset + 8 <= to) {
    let size = u32(buf, offset)
    const type = ascii(buf, offset + 4, 4)
    let header = 8
    if (size === 1) {
      if (offset + 16 > to) break
      size = u64(buf, offset + 8)
      header = 16
    } else if (size === 0) {
      size = to - offset
    }
    if (size < header || offset + size > to) break
    boxes.push({ type, start: offset + header, end: offset + size })
    offset += size
  }
  return boxes
}

function findChild(buf: Uint8Array, parent: Box, type: string): Box | undefined {
  return childBoxes(buf, parent.start, parent.end).find((box) => box.type === type)
}

function findPath(buf: Uint8Array, parent: Box, path: string[]): Box | undefined {
  let current: Box | undefined = parent
  for (const type of path) {
    if (!current) return undefined
    current = findChild(buf, current, type)
  }
  return current
}

/** Depth-first search for a box type below `parent` (esds sits inside a QuickTime `wave` box in .mov files). */
function findDeep(buf: Uint8Array, from: number, to: number, type: string, depth = 0): Box | undefined {
  if (depth > 4) return undefined
  for (const box of childBoxes(buf, from, to)) {
    if (box.type === type) return box
    if (box.type === 'wave' || box.type === 'mp4a') {
      const inner = findDeep(buf, box.start, box.end, type, depth + 1)
      if (inner) return inner
    }
  }
  return undefined
}

async function readTopLevel(source: ByteSource): Promise<{ moov?: Box; fragmented: boolean }> {
  let offset = 0
  let moov: Box | undefined
  let fragmented = false
  while (offset + 8 <= source.size) {
    const head = await source.read(offset, 16)
    if (head.length < 8) break
    let size = u32(head, 0)
    const type = ascii(head, 4, 4)
    let header = 8
    if (size === 1) {
      if (head.length < 16) break
      size = u64(head, 8)
      header = 16
    } else if (size === 0) {
      size = source.size - offset
    }
    if (size < header) break
    if (type === 'moov') moov = { type, start: offset + header, end: Math.min(source.size, offset + size) }
    if (type === 'moof') fragmented = true
    offset += size
  }
  return { moov, fragmented }
}

interface SampleEntry {
  codec: string
  sampleRate: number
  numberOfChannels: number
  description?: Uint8Array
}

function readDescriptorLength(b: Uint8Array, o: number): { length: number; next: number } {
  let length = 0
  let next = o
  for (let i = 0; i < 4; i++) {
    const byte = b[next++]
    length = (length << 7) | (byte & 0x7f)
    if (!(byte & 0x80)) break
  }
  return { length, next }
}

/** ES_Descriptor → DecoderConfigDescriptor → objectTypeIndication + DecoderSpecificInfo (AudioSpecificConfig). */
function parseEsds(buf: Uint8Array, box: Box): { objectType: number; specific?: Uint8Array } | null {
  let o = box.start + 4 // version + flags
  if (buf[o] !== 0x03) return null
  let len = readDescriptorLength(buf, o + 1)
  o = len.next + 2 // ES_ID
  const flags = buf[o++]
  if (flags & 0x80) o += 2
  if (flags & 0x40) o += 1 + buf[o]
  if (flags & 0x20) o += 2
  if (buf[o] !== 0x04) return null
  len = readDescriptorLength(buf, o + 1)
  const configEnd = len.next + len.length
  const objectType = buf[len.next]
  o = len.next + 13
  if (o < configEnd && buf[o] === 0x05) {
    const info = readDescriptorLength(buf, o + 1)
    return { objectType, specific: buf.slice(info.next, info.next + info.length) }
  }
  return { objectType }
}

function aacObjectType(asc: Uint8Array): number {
  const type = asc[0] >> 3
  return type === 31 ? 32 + (((asc[0] & 0x07) << 3) | (asc[1] >> 5)) : type
}

function parseSampleEntry(buf: Uint8Array, entry: Box, format: string): SampleEntry | null {
  // SampleEntry (6 reserved + 2 data_reference_index), then the sound description; QuickTime versions 1 and 2
  // extend it, so the child boxes start later.
  const base = entry.start + 8
  const version = u16(buf, base)
  let channels = u16(buf, base + 8)
  let sampleRate = u32(buf, base + 16) / 65536
  let children = base + 20
  if (version === 1) children = base + 36
  if (version === 2) {
    const view = new DataView(buf.buffer, buf.byteOffset + base + 24, 8)
    sampleRate = view.getFloat64(0)
    channels = u32(buf, base + 32)
    children = base + 56
  }
  if (format === 'mp4a') {
    const esdsBox = findDeep(buf, children, entry.end, 'esds')
    if (!esdsBox) return null
    const esds = parseEsds(buf, esdsBox)
    if (!esds) return null
    if (esds.objectType === 0x69 || esds.objectType === 0x6b) {
      return { codec: 'mp3', sampleRate, numberOfChannels: channels }
    }
    const isAac = esds.objectType === 0x40 || (esds.objectType >= 0x66 && esds.objectType <= 0x68)
    if (!isAac || !esds.specific || esds.specific.length < 2) return null
    const objectType = esds.objectType === 0x40 ? aacObjectType(esds.specific) : 2
    return { codec: `mp4a.40.${objectType}`, sampleRate, numberOfChannels: channels, description: esds.specific }
  }
  if (format === '.mp3') return { codec: 'mp3', sampleRate, numberOfChannels: channels }
  if (format === 'Opus') {
    const dOps = childBoxes(buf, children, entry.end).find((box) => box.type === 'dOps')
    if (!dOps || dOps.end - dOps.start < 11) return null
    const d = buf.subarray(dOps.start, dOps.end)
    const outChannels = d[1]
    // WebCodecs takes the Ogg OpusHead (little-endian); dOps carries the same fields big-endian.
    const head = new Uint8Array(19 + (d[10] ? 2 + outChannels : 0))
    head.set([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64, 1, outChannels])
    head[10] = d[3]
    head[11] = d[2]
    head[12] = d[7]
    head[13] = d[6]
    head[14] = d[5]
    head[15] = d[4]
    head[16] = d[9]
    head[17] = d[8]
    head[18] = d[10]
    if (d[10]) head.set(d.subarray(11, 13 + outChannels), 19)
    return { codec: 'opus', sampleRate: 48_000, numberOfChannels: outChannels, description: head }
  }
  return null
}

interface SampleTable {
  sizes: (index: number) => number
  count: number
  chunkOffsets: number[]
  /** [firstChunk (1-based), samplesPerChunk] runs. */
  stsc: Array<[number, number]>
  /** [sampleCount, delta] runs, in track timescale units. */
  stts: Array<[number, number]>
}

function parseSampleTable(buf: Uint8Array, stbl: Box): SampleTable | null {
  const stsz = findChild(buf, stbl, 'stsz')
  const stz2 = findChild(buf, stbl, 'stz2')
  const stco = findChild(buf, stbl, 'stco')
  const co64 = findChild(buf, stbl, 'co64')
  const stscBox = findChild(buf, stbl, 'stsc')
  const sttsBox = findChild(buf, stbl, 'stts')
  if ((!stsz && !stz2) || (!stco && !co64) || !stscBox || !sttsBox) return null

  // A damaged count would be read as millions of entries: a table holds only what fits in its box.
  const fits = (box: Box, at: number, n: number, each: number): boolean => n * each <= box.end - at
  if (!fits(stscBox, stscBox.start + 8, u32(buf, stscBox.start + 4), 12)) return null
  if (!fits(sttsBox, sttsBox.start + 8, u32(buf, sttsBox.start + 4), 8)) return null
  const offsetBox = (stco ?? co64) as Box
  if (!fits(offsetBox, offsetBox.start + 8, u32(buf, offsetBox.start + 4), stco ? 4 : 8)) return null

  let sizes: (index: number) => number
  let count: number
  if (stsz) {
    const constant = u32(buf, stsz.start + 4)
    count = u32(buf, stsz.start + 8)
    const table = stsz.start + 12
    // One size for every sample: their count is bounded by the largest moov that is read.
    if (constant ? count > MAX_MOOV_BYTES : !fits(stsz, table, count, 4)) return null
    sizes = constant ? () => constant : (i) => u32(buf, table + i * 4)
  } else {
    const box = stz2 as Box
    const field = buf[box.start + 7]
    count = u32(buf, box.start + 8)
    const table = box.start + 12
    if (!fits(box, table, count, field / 8)) return null
    if (field === 16) sizes = (i) => u16(buf, table + i * 2)
    else if (field === 8) sizes = (i) => buf[table + i]
    else return null
  }

  const chunkOffsets: number[] = []
  if (stco) {
    const n = u32(buf, stco.start + 4)
    for (let i = 0; i < n; i++) chunkOffsets.push(u32(buf, stco.start + 8 + i * 4))
  } else {
    const box = co64 as Box
    const n = u32(buf, box.start + 4)
    for (let i = 0; i < n; i++) chunkOffsets.push(u64(buf, box.start + 8 + i * 8))
  }

  const stsc: Array<[number, number]> = []
  const stscCount = u32(buf, stscBox.start + 4)
  for (let i = 0; i < stscCount; i++) {
    const o = stscBox.start + 8 + i * 12
    stsc.push([u32(buf, o), u32(buf, o + 4)])
  }
  const stts: Array<[number, number]> = []
  const sttsCount = u32(buf, sttsBox.start + 4)
  for (let i = 0; i < sttsCount; i++) {
    const o = sttsBox.start + 8 + i * 8
    stts.push([u32(buf, o), u32(buf, o + 4)])
  }
  if (!stsc.length || !stts.length) return null
  return { sizes, count, chunkOffsets, stsc, stts }
}

async function openMp4(source: ByteSource): Promise<ImportAudioStream | null> {
  const { moov: moovRef, fragmented } = await readTopLevel(source)
  if (!moovRef || fragmented) return null
  const moovLength = moovRef.end - moovRef.start
  if (moovLength <= 0 || moovLength > MAX_MOOV_BYTES) return null
  const buf = await source.read(moovRef.start, moovLength)
  const moov: Box = { type: 'moov', start: 0, end: buf.length }
  if (findChild(buf, moov, 'mvex')) return null

  for (const trak of childBoxes(buf, moov.start, moov.end).filter((box) => box.type === 'trak')) {
    const mdia = findChild(buf, trak, 'mdia')
    const hdlr = mdia && findChild(buf, mdia, 'hdlr')
    if (!mdia || !hdlr || ascii(buf, hdlr.start + 8, 4) !== 'soun') continue
    const mdhd = findChild(buf, mdia, 'mdhd')
    const stbl = findPath(buf, mdia, ['minf', 'stbl'])
    const stsd = stbl && findChild(buf, stbl, 'stsd')
    if (!mdhd || !stbl || !stsd || u32(buf, stsd.start + 4) < 1) continue
    const v1 = buf[mdhd.start] === 1
    const timescale = u32(buf, mdhd.start + (v1 ? 20 : 12))
    if (!timescale) continue
    const entry = childBoxes(buf, stsd.start + 8, stsd.end)[0]
    if (!entry) continue
    const sample = parseSampleEntry(buf, entry, entry.type)
    const table = parseSampleTable(buf, stbl)
    if (!sample || !table || !table.count) continue

    let ticks = 0
    for (const [n, delta] of table.stts) ticks += n * delta
    const config: ImportAudioConfig = {
      kind: 'encoded',
      codec: sample.codec,
      sampleRate: Math.round(sample.sampleRate) || 44_100,
      numberOfChannels: sample.numberOfChannels || 2,
      description: sample.description,
      durationSec: ticks ? ticks / timescale : null
    }
    return { config, batches: (max) => group(mp4Packets(source, table, timescale), max) }
  }
  return null
}

async function* mp4Packets(source: ByteSource, table: SampleTable, timescale: number): AsyncGenerator<ImportPacket> {
  let sampleIndex = 0
  let sttsRun = 0
  let sttsLeft = table.stts[0][0]
  let ticks = 0
  for (let chunk = 0; chunk < table.chunkOffsets.length && sampleIndex < table.count; chunk++) {
    let run = 0
    while (run + 1 < table.stsc.length && table.stsc[run + 1][0] <= chunk + 1) run++
    const inChunk = Math.min(table.stsc[run][1], table.count - sampleIndex)
    // One read per chunk, split into READ_BLOCK pieces for a pathological interleave.
    let base = table.chunkOffsets[chunk]
    let pending = inChunk
    while (pending > 0) {
      let span = 0
      let n = 0
      while (n < pending && (n === 0 || span + table.sizes(sampleIndex + n) <= READ_BLOCK)) {
        span += table.sizes(sampleIndex + n)
        n++
      }
      const bytes = await source.read(base, span)
      if (bytes.length < span) return
      let at = 0
      for (let i = 0; i < n; i++) {
        const size = table.sizes(sampleIndex)
        while (sttsLeft === 0 && sttsRun + 1 < table.stts.length) sttsLeft = table.stts[++sttsRun][0]
        const delta = table.stts[sttsRun][1]
        yield {
          data: bytes.slice(at, at + size),
          timestampUs: Math.round((ticks * 1e6) / timescale),
          durationUs: Math.round((delta * 1e6) / timescale)
        }
        ticks += delta
        sttsLeft--
        at += size
        sampleIndex++
      }
      base += span
      pending -= n
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// WAV

async function openWav(source: ByteSource): Promise<ImportAudioStream | null> {
  let offset = 12
  let fmt: Uint8Array | null = null
  let dataStart = -1
  let dataLength = 0
  while (offset + 8 <= source.size) {
    const head = await source.read(offset, 8)
    const id = ascii(head, 0, 4)
    const size = le32(head, 4)
    if (id === 'fmt ') fmt = await source.read(offset + 8, Math.min(size, 64))
    if (id === 'data') {
      dataStart = offset + 8
      // A streaming writer leaves 0 or 0xFFFFFFFF here: the data then runs to the end of the file.
      dataLength = size === 0 || size === 0xffffffff ? source.size - dataStart : Math.min(size, source.size - dataStart)
      break
    }
    offset += 8 + size + (size & 1)
  }
  if (!fmt || fmt.length < 16 || dataStart < 0) return null
  let format = le16(fmt, 0)
  const numberOfChannels = le16(fmt, 2)
  const sampleRate = le32(fmt, 4)
  const blockAlign = le16(fmt, 12)
  const bits = le16(fmt, 14)
  if (format === 0xfffe && fmt.length >= 26) format = le16(fmt, 24)
  const sampleFormat =
    format === 1 && bits === 8
      ? 'u8'
      : format === 1 && bits === 16
        ? 's16'
        : format === 1 && bits === 24
          ? 's24'
          : format === 1 && bits === 32
            ? 's32'
            : format === 3 && bits === 32
              ? 'f32'
              : null
  if (!sampleFormat || !numberOfChannels || !sampleRate || blockAlign !== (bits / 8) * numberOfChannels) return null
  const frames = Math.floor(dataLength / blockAlign)
  const config: ImportAudioConfig = {
    kind: 'pcm',
    sampleFormat,
    sampleRate,
    numberOfChannels,
    durationSec: frames / sampleRate
  }
  async function* packets(): AsyncGenerator<ImportPacket> {
    // About a quarter second per packet, aligned to whole frames.
    const framesPerPacket = Math.max(1, Math.floor(sampleRate / 4))
    for (let frame = 0; frame < frames; frame += framesPerPacket) {
      const count = Math.min(framesPerPacket, frames - frame)
      const data = await source.read(dataStart + frame * blockAlign, count * blockAlign)
      if (data.length < count * blockAlign) return
      yield {
        data,
        timestampUs: Math.round((frame * 1e6) / sampleRate),
        durationUs: Math.round((count * 1e6) / sampleRate)
      }
    }
  }
  return { config, batches: (max) => group(packets(), max) }
}

// ---------------------------------------------------------------------------------------------------------------
// MP3 (MPEG-1, 2 and 2.5 layer III)

const MP3_BITRATES = {
  v1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  v2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
}
const MP3_RATES: Record<number, number[]> = {
  3: [44_100, 48_000, 32_000],
  2: [22_050, 24_000, 16_000],
  0: [11_025, 12_000, 8_000]
}

export interface Mp3Frame {
  length: number
  sampleRate: number
  channels: number
  samples: number
  bitrate: number
}

/** Parses an MPEG audio layer III frame header; null when `b[o..o+4]` is not one. */
export function mp3FrameHeader(b: Uint8Array, o: number): Mp3Frame | null {
  if (o + 4 > b.length || b[o] !== 0xff || (b[o + 1] & 0xe0) !== 0xe0) return null
  const version = (b[o + 1] >> 3) & 0x03
  const layer = (b[o + 1] >> 1) & 0x03
  const bitrateIndex = b[o + 2] >> 4
  const rateIndex = (b[o + 2] >> 2) & 0x03
  if (version === 1 || layer !== 1 || bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) return null
  const bitrate = (version === 3 ? MP3_BITRATES.v1 : MP3_BITRATES.v2)[bitrateIndex] * 1000
  const sampleRate = MP3_RATES[version][rateIndex]
  const padding = (b[o + 2] >> 1) & 0x01
  const samples = version === 3 ? 1152 : 576
  const length = Math.floor(((samples / 8) * bitrate) / sampleRate) + padding
  const channels = b[o + 3] >> 6 === 3 ? 1 : 2
  return { length, sampleRate, channels, samples, bitrate }
}

function id3v2Length(head: Uint8Array): number {
  if (ascii(head, 0, 3) !== 'ID3' || head.length < 10) return 0
  const size = ((head[6] & 0x7f) << 21) | ((head[7] & 0x7f) << 14) | ((head[8] & 0x7f) << 7) | (head[9] & 0x7f)
  return 10 + size + (head[5] & 0x10 ? 10 : 0)
}

async function openMp3(source: ByteSource): Promise<ImportAudioStream | null> {
  const head = await source.read(0, Math.min(source.size, 64 * 1024))
  let start = id3v2Length(head)
  let probe = start < head.length ? head : await source.read(start, Math.min(source.size - start, 64 * 1024))
  let base = start < head.length ? 0 : start
  // Find two consecutive valid frames near the start so a stray 0xFFE byte in a tag does not pass as MP3.
  let first: Mp3Frame | null = null
  for (let i = start - base; i + 4 <= probe.length && i < start - base + 8192; i++) {
    const frame = mp3FrameHeader(probe, i)
    if (!frame) continue
    const next = mp3FrameHeader(probe, i + frame.length)
    if (next && next.sampleRate === frame.sampleRate) {
      first = frame
      start = base + i
      break
    }
  }
  if (!first) return null
  if (base !== 0 || start + 64 > probe.length) {
    probe = await source.read(start, Math.min(source.size - start, 256))
    base = start
  }
  const firstBytes = probe.subarray(start - base)
  const durationSec = mp3Duration(firstBytes, first, source.size - start)
  const config: ImportAudioConfig = {
    kind: 'encoded',
    codec: 'mp3',
    sampleRate: first.sampleRate,
    numberOfChannels: first.channels,
    durationSec
  }
  async function* packets(): AsyncGenerator<ImportPacket> {
    let offset = start
    let frames = 0
    let block: Uint8Array = new Uint8Array(0)
    let blockStart = offset
    while (offset + 4 <= source.size) {
      if (offset + 4 > blockStart + block.length) {
        block = await source.read(offset, READ_BLOCK)
        blockStart = offset
        if (block.length < 4) return
      }
      const at = offset - blockStart
      if (ascii(block, at, 3) === 'TAG') return
      const frame = mp3FrameHeader(block, at)
      if (!frame) {
        offset++ // resync after junk
        continue
      }
      if (at + frame.length > block.length) {
        if (offset + frame.length > source.size) return
        block = await source.read(offset, Math.max(READ_BLOCK, frame.length))
        blockStart = offset
        continue
      }
      yield {
        data: block.slice(at, at + frame.length),
        timestampUs: Math.round((frames * first!.samples * 1e6) / first!.sampleRate),
        durationUs: Math.round((frame.samples * 1e6) / frame.sampleRate)
      }
      frames++
      offset += frame.length
    }
  }
  return { config, batches: (max) => group(packets(), max) }
}

/** Xing/Info or VBRI frame count when present, else a constant-bitrate estimate. */
function mp3Duration(frameBytes: Uint8Array, frame: Mp3Frame, audioBytes: number): number | null {
  const mono = frame.channels === 1
  const xingAt = frame.samples === 1152 ? (mono ? 21 : 36) : mono ? 13 : 21
  const tag = ascii(frameBytes, xingAt, 4)
  if ((tag === 'Xing' || tag === 'Info') && frameBytes[xingAt + 7] & 0x01) {
    return (u32(frameBytes, xingAt + 8) * frame.samples) / frame.sampleRate
  }
  if (ascii(frameBytes, 36, 4) === 'VBRI') return (u32(frameBytes, 36 + 14) * frame.samples) / frame.sampleRate
  return frame.bitrate ? (audioBytes * 8) / frame.bitrate : null
}
