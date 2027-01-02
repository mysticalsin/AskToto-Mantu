import { describe, expect, it } from 'vitest'
import { openImportAudioStream, type ByteSource } from './import-demux'

const be32 = (n: number): Buffer => {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(n >>> 0)
  return b
}
const box = (type: string, ...parts: Buffer[]): Buffer => {
  const body = Buffer.concat(parts)
  return Buffer.concat([be32(body.length + 8), Buffer.from(type, 'latin1'), body])
}
const full = (type: string, ...parts: Buffer[]): Buffer => box(type, be32(0), ...parts)

/** A small M4A whose table counts can be overwritten. */
function m4a(counts: { stts?: number; stsc?: number; stsz?: number; stco?: number }): ByteSource {
  const esds = full(
    'esds',
    Buffer.from([3, 25, 0, 1, 0, 4, 17, 0x40, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 5, 2, 0x12, 0x10])
  )
  const entry = box(
    'mp4a',
    Buffer.alloc(6),
    Buffer.from([0, 1]),
    Buffer.alloc(8),
    Buffer.from([0, 2, 0, 16]),
    Buffer.alloc(4),
    be32(44_100 * 65_536),
    esds
  )
  const stbl = box(
    'stbl',
    full('stsd', be32(1), entry),
    full('stts', be32(counts.stts ?? 1), be32(1), be32(1024)),
    full('stsc', be32(counts.stsc ?? 1), be32(1), be32(1), be32(1)),
    full('stsz', be32(0), be32(counts.stsz ?? 1), be32(10)),
    full('stco', be32(counts.stco ?? 1), be32(8))
  )
  const mdia = box(
    'mdia',
    full('mdhd', be32(0), be32(0), be32(44_100), be32(1024), be32(0)),
    full('hdlr', be32(0), Buffer.from('soun'), Buffer.alloc(13)),
    box('minf', stbl)
  )
  const file = Buffer.concat([box('ftyp', Buffer.from('M4A ')), box('moov', box('trak', mdia))])
  return { size: file.length, read: async (o, l) => new Uint8Array(file.subarray(o, o + l)) }
}

describe('a damaged recording cannot exhaust memory', () => {
  it('reads the sound file', async () => {
    expect(await openImportAudioStream(m4a({}))).not.toBeNull()
  })

  it.each(['stts', 'stsc', 'stsz', 'stco'] as const)('refuses a %s count its table cannot hold', async (table) => {
    expect(await openImportAudioStream(m4a({ [table]: 0x00ffffff }))).toBeNull()
  })
})
