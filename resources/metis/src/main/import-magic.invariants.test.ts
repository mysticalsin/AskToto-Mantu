import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { isAudioOrVideoMagic } from './import-magic'

describe('import-magic invariants (fast-check)', () => {
  it('always rejects UTF-16LE BOM 0xFF 0xFE regardless of trailing bytes', () => {
    fc.assert(
      fc.property(fc.uint8Array({ minLength: 1, maxLength: 64 }), (tail) => {
        const buf = new Uint8Array(2 + tail.length)
        buf[0] = 0xff
        buf[1] = 0xfe
        buf.set(tail, 2)
        expect(isAudioOrVideoMagic(buf)).toBe(false)
      }),
      { seed: 20261218, numRuns: 200 }
    )
  })

  it('accepts valid MPEG audio sync frames and rejects reserved layer 00', () => {
    const validSecondByte = fc.integer({ min: 0xe0, max: 0xff }).filter((b) => (b & 0x06) !== 0 && b !== 0xfe)
    const invalidLayerByte = fc
      .integer({ min: 0xe0, max: 0xff })
      .filter((b) => (b & 0x06) === 0 && (b & 0xf6) !== 0xf0)

    fc.assert(
      fc.property(validSecondByte, fc.uint8Array({ minLength: 2, maxLength: 16 }), (b1, tail) => {
        const buf = new Uint8Array(2 + tail.length)
        buf[0] = 0xff
        buf[1] = b1
        buf.set(tail, 2)
        expect(isAudioOrVideoMagic(buf)).toBe(true)
      }),
      { seed: 20261219, numRuns: 150 }
    )

    fc.assert(
      fc.property(invalidLayerByte, fc.uint8Array({ minLength: 2, maxLength: 16 }), (b1, tail) => {
        const buf = new Uint8Array(2 + tail.length)
        buf[0] = 0xff
        buf[1] = b1
        buf.set(tail, 2)
        expect(isAudioOrVideoMagic(buf)).toBe(false)
      }),
      { seed: 20261220, numRuns: 150 }
    )
  })

  it('validates ISO-BMFF box sizes and rejects ASCII-prefixed text and still-image ftyp brands', () => {
    const atomArb = fc.constantFrom('ftyp', 'moov', 'mdat', 'wide', 'free', 'skip', 'pnot')
    const asciiPrefixArb = fc
      .array(fc.integer({ min: 0x41, max: 0x7a }), { minLength: 4, maxLength: 4 })
      .map((arr) => Uint8Array.from(arr))
    const imageBrandArb = fc.constantFrom(
      'heic',
      'heix',
      'hevc',
      'hevx',
      'mif1',
      'msf1',
      'avif',
      'avis',
      'jp2 ',
      'jpx ',
      'jxl '
    )
    const mediaBrandArb = fc.constantFrom('isom', 'mp42', 'M4A ', 'qt  ', '3gp4')
    const validSizeArb = fc.oneof(fc.constant(0), fc.constant(1), fc.integer({ min: 8, max: 0x3fffffff }))

    // Printable ASCII prefix like "The ftyp..." must be rejected (box size >= 0x40000000)
    fc.assert(
      fc.property(asciiPrefixArb, atomArb, (prefix, atom) => {
        const buf = Buffer.alloc(16)
        buf.set(prefix, 0)
        buf.write(atom, 4, 'ascii')
        buf.write('isom', 8, 'ascii')
        expect(isAudioOrVideoMagic(buf)).toBe(false)
      }),
      { seed: 20261221, numRuns: 150 }
    )

    // Still-image ftyp brands must be rejected even with valid box size
    fc.assert(
      fc.property(validSizeArb, imageBrandArb, (size, brand) => {
        const buf = Buffer.alloc(16)
        buf.writeUInt32BE(size, 0)
        buf.write('ftyp', 4, 'ascii')
        buf.write(brand, 8, 'ascii')
        expect(isAudioOrVideoMagic(buf)).toBe(false)
      }),
      { seed: 20261222, numRuns: 150 }
    )

    // Audio/video ftyp brands with valid box size must be accepted
    fc.assert(
      fc.property(validSizeArb, mediaBrandArb, (size, brand) => {
        const buf = Buffer.alloc(16)
        buf.writeUInt32BE(size, 0)
        buf.write('ftyp', 4, 'ascii')
        buf.write(brand, 8, 'ascii')
        expect(isAudioOrVideoMagic(buf)).toBe(true)
      }),
      { seed: 20261223, numRuns: 150 }
    )
  })
})
