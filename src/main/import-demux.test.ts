import { describe, expect, it } from 'vitest'
import { mp3FrameHeader, openImportAudioStream, type ByteSource, type ImportPacket } from './import-demux'

function memory(bytes: Uint8Array): ByteSource {
  return { size: bytes.length, read: async (offset, length) => bytes.slice(offset, Math.min(bytes.length, offset + length)) }
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

function be32(n: number): Uint8Array {
  return new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255])
}

function be16(n: number): Uint8Array {
  return new Uint8Array([(n >>> 8) & 255, n & 255])
}

function box(type: string, ...payload: Uint8Array[]): Uint8Array {
  const body = concat(...payload)
  return concat(be32(8 + body.length), new TextEncoder().encode(type), body)
}

const zeros = (n: number): Uint8Array => new Uint8Array(n)

async function collect(stream: { batches(max: number): AsyncGenerator<ImportPacket[]> }, max = 1 << 20) {
  const batches: ImportPacket[][] = []
  for await (const batch of stream.batches(max)) batches.push(batch)
  return batches
}

/** An M4A with ftyp, then mdat, then moov (the "moov last" layout phone recorders write). */
function m4a(packets: Uint8Array[]): Uint8Array {
  const ftyp = box('ftyp', new TextEncoder().encode('M4A '), be32(0), new TextEncoder().encode('isomM4A '))
  const mdatPayload = concat(...packets)
  const mdat = box('mdat', mdatPayload)
  const mdatData = ftyp.length + 8
  // Chunk 1 holds packets 0-1, chunk 2 holds packet 2 (two stsc runs).
  const offsets = [mdatData, mdatData + packets[0].length + packets[1].length]
  const asc = new Uint8Array([0x12, 0x10]) // AAC-LC, 44.1 kHz, stereo
  const esds = box(
    'esds',
    be32(0),
    new Uint8Array([0x03, 3 + 2 + 13 + 2 + asc.length, 0, 1, 0]),
    new Uint8Array([0x04, 13 + 2 + asc.length, 0x40, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
    new Uint8Array([0x05, asc.length]),
    asc
  )
  const mp4a = box('mp4a', zeros(6), be16(1), be16(0), be16(0), be32(0), be16(2), be16(16), be16(0), be16(0), be32(44_100 * 65_536), esds)
  const stbl = box(
    'stbl',
    box('stsd', be32(0), be32(1), mp4a),
    box('stts', be32(0), be32(1), be32(packets.length), be32(1024)),
    box('stsc', be32(0), be32(2), be32(1), be32(2), be32(1), be32(2), be32(1), be32(1)),
    box('stsz', be32(0), be32(0), be32(packets.length), ...packets.map((p) => be32(p.length))),
    box('stco', be32(0), be32(offsets.length), ...offsets.map(be32))
  )
  const mdia = box(
    'mdia',
    box('mdhd', be32(0), be32(0), be32(0), be32(44_100), be32(1024 * packets.length), be16(0), be16(0)),
    box('hdlr', be32(0), be32(0), new TextEncoder().encode('soun'), zeros(12), new Uint8Array([0])),
    box('minf', stbl)
  )
  const moov = box('moov', box('trak', mdia))
  return concat(ftyp, mdat, moov)
}

describe('openImportAudioStream', () => {
  // MEETINGS-AC-26
  it('reads the AAC track of an MP4 whose moov comes last, packet by packet', async () => {
    const packets = [new Uint8Array([1, 1, 1]), new Uint8Array([2, 2]), new Uint8Array([3, 3, 3, 3])]
    const stream = await openImportAudioStream(memory(m4a(packets)))
    expect(stream?.config).toEqual({
      kind: 'encoded',
      codec: 'mp4a.40.2',
      sampleRate: 44_100,
      numberOfChannels: 2,
      description: new Uint8Array([0x12, 0x10]),
      durationSec: (3 * 1024) / 44_100
    })
    const batches = await collect(stream!)
    const all = batches.flat()
    expect(all.map((p) => Array.from(p.data))).toEqual(packets.map((p) => Array.from(p)))
    expect(all.map((p) => p.timestampUs)).toEqual([0, 23_220, 46_440])
    expect(all.every((p) => p.durationUs === 23_220)).toBe(true)
  })

  it('splits packets into batches no larger than the limit', async () => {
    const packets = [new Uint8Array(4), new Uint8Array(4), new Uint8Array(4)]
    const batches = await collect((await openImportAudioStream(memory(m4a(packets))))!, 8)
    expect(batches.map((b) => b.length)).toEqual([2, 1])
  })

  // MEETINGS-AC-27
  it('streams a 16-bit stereo WAV as PCM with its format', async () => {
    const frames = 48_000
    const data = new Uint8Array(frames * 4)
    const header = concat(
      new TextEncoder().encode('RIFF'),
      new Uint8Array([0, 0, 0, 0]),
      new TextEncoder().encode('WAVEfmt '),
      new Uint8Array([16, 0, 0, 0, 1, 0, 2, 0]),
      new Uint8Array([0x80, 0xbb, 0, 0, 0x00, 0xee, 0x02, 0, 4, 0, 16, 0]),
      new TextEncoder().encode('data'),
      new Uint8Array([0, 0xee, 0x02, 0])
    )
    const stream = await openImportAudioStream(memory(concat(header, data)))
    expect(stream?.config).toEqual({ kind: 'pcm', sampleFormat: 's16', sampleRate: 48_000, numberOfChannels: 2, durationSec: 1 })
    const all = (await collect(stream!)).flat()
    expect(all.reduce((n, p) => n + p.data.length, 0)).toBe(data.length)
    expect(all[1].timestampUs).toBe(250_000)
  })

  // MEETINGS-AC-27
  it('streams an MP3 frame by frame after its ID3 tag, with a bitrate duration', async () => {
    const frame = new Uint8Array(417)
    frame.set([0xff, 0xfb, 0x90, 0x64]) // MPEG-1 layer III, 128 kb/s, 44.1 kHz, joint stereo
    const id3 = concat(new TextEncoder().encode('ID3'), new Uint8Array([3, 0, 0, 0, 0, 0, 5]), zeros(5))
    const stream = await openImportAudioStream(memory(concat(id3, frame, frame, frame)))
    expect(stream?.config.kind).toBe('encoded')
    expect(stream?.config).toMatchObject({ codec: 'mp3', sampleRate: 44_100, numberOfChannels: 2 })
    expect(stream?.config.durationSec).toBeCloseTo((3 * 417 * 8) / 128_000, 5)
    const all = (await collect(stream!)).flat()
    expect(all).toHaveLength(3)
    expect(all.map((p) => p.data.length)).toEqual([417, 417, 417])
    expect(all[2].timestampUs).toBe(Math.round((2 * 1152 * 1e6) / 44_100))
  })

  // MEETINGS-AC-28
  it('returns null for a fragmented MP4, WebM and unknown bytes', async () => {
    const fragmented = concat(
      box('ftyp', new TextEncoder().encode('iso5'), be32(0)),
      box('moov', box('mvex', box('trex', zeros(24)))),
      box('moof', zeros(8)),
      box('mdat', zeros(16))
    )
    expect(await openImportAudioStream(memory(fragmented))).toBeNull()
    const webm = concat(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]), zeros(64))
    expect(await openImportAudioStream(memory(webm))).toBeNull()
    expect(await openImportAudioStream(memory(new TextEncoder().encode('just some text, not audio at all')))).toBeNull()
  })
})

describe('mp3FrameHeader', () => {
  it('reads MPEG-2 layer III frames and rejects layer II', () => {
    // MPEG-2, layer III, 64 kb/s, 22.05 kHz, mono
    expect(mp3FrameHeader(new Uint8Array([0xff, 0xf3, 0x80, 0xc0]), 0)).toEqual({
      length: 208,
      sampleRate: 22_050,
      channels: 1,
      samples: 576,
      bitrate: 64_000
    })
    expect(mp3FrameHeader(new Uint8Array([0xff, 0xfd, 0x90, 0x64]), 0)).toBeNull()
  })
})
