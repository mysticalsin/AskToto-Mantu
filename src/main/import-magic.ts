import { open } from 'node:fs/promises'

const HEADER = 192

const QT_ATOMS = new Set(['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip', 'pnot'])
const STILL_IMAGE_BRANDS = new Set([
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
])

/** True when the first bytes look like an audio or video container the import decoder is allowed to read. */
export function isAudioOrVideoMagic(buf: Uint8Array): boolean {
  if (buf.length < 3) return false
  const ascii = (start: number, n: number): string => String.fromCharCode(...buf.subarray(start, start + n))

  if (ascii(0, 4) === 'RIFF' && buf.length >= 12) {
    const sub = ascii(8, 4)
    if (sub === 'WAVE' || sub === 'AVI ' || sub === 'QLCM') return true
  }
  if (buf.length >= 4 && (ascii(0, 4) === 'RF64' || ascii(0, 4) === 'BW64')) return true // 64-bit WAV
  if (ascii(0, 4) === 'FORM' && buf.length >= 12 && (ascii(8, 4) === 'AIFF' || ascii(8, 4) === 'AIFC')) {
    return true
  }
  if (buf.length >= 4 && ascii(0, 4) === 'caff') return true // Apple Core Audio Format (.caf)
  if (ascii(0, 3) === 'ID3') return true
  if (ascii(0, 4) === 'fLaC') return true
  if (ascii(0, 4) === 'OggS') return true
  if (ascii(0, 4) === '#!AM') return true
  if (buf.length >= 4 && ascii(0, 4) === 'wvpk') return true // WavPack (.wv)
  if (buf.length >= 4 && ascii(0, 4) === 'MAC ') return true // Monkey's Audio (.ape)
  if (buf.length >= 4 && ascii(0, 4) === '.snd') return true // Sun/NeXT (.au / .snd)
  if (buf.length >= 4 && (ascii(0, 4) === 'MPCK' || ascii(0, 3) === 'MP+')) return true // Musepack
  if (buf.length >= 4 && (buf[0] === 0x02 || buf[0] === 0x03) && (ascii(1, 3) === 'dss' || ascii(1, 3) === 'ds2')) {
    return true // Olympus / Philips dictation (.dss / .ds2)
  }
  if (buf.length >= 4 && buf[0] === 0x46 && buf[1] === 0x4c && buf[2] === 0x56 && buf[3] === 0x01) {
    return true // Flash Video (.flv)
  }
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return true // EBML (webm/mkv/mka)
  if (buf[0] === 0x30 && buf[1] === 0x26 && buf[2] === 0xb2 && buf[3] === 0x75) {
    return true // ASF / WMA / WMV
  }
  if (
    buf.length >= 4 &&
    buf[0] === 0x00 &&
    buf[1] === 0x00 &&
    buf[2] === 0x01 &&
    (buf[3] === 0xba || buf[3] === 0xb3)
  ) {
    return true // MPEG-PS (.mpg / .mpeg)
  }
  if (buf.length >= 189 && buf[0] === 0x47 && buf[188] === 0x47) return true // MPEG-TS (.ts / .mts / .m2ts)
  if (buf.length >= 4 && buf[0] === 0x06 && buf[1] === 0x0e && buf[2] === 0x2b && buf[3] === 0x34) {
    return true // MXF broadcast container
  }
  if (buf[0] === 0x0b && buf[1] === 0x77) return true // AC-3 / E-AC-3
  if (buf.length >= 4 && buf[0] === 0x7f && buf[1] === 0xfe && buf[2] === 0x80 && buf[3] === 0x01) {
    return true // DTS
  }
  if (buf.length >= 8) {
    const atom = ascii(4, 4)
    if (QT_ATOMS.has(atom)) {
      const size = ((buf[0] << 24) | (buf[1] << 16) | (buf[2] << 8) | buf[3]) >>> 0
      const validBoxSize = size === 0 || size === 1 || (size >= 8 && size < 0x40000000)
      if (validBoxSize) {
        if (atom === 'ftyp' && buf.length >= 12 && STILL_IMAGE_BRANDS.has(ascii(8, 4))) {
          return false
        }
        return true // mp4/m4a/m4b/mov/3gp/alac
      }
    }
  }
  // ADTS AAC frame sync (ISO/IEC 13818-7 / 14496-3): layer bits are always 00 (0xFF 0xF0/0xF1/0xF8/0xF9)
  if (buf[0] === 0xff && (buf[1] & 0xf6) === 0xf0) {
    return true
  }
  // MPEG Layer I/II/III (MP3 / MP2) frame sync (exclude UTF-16LE BOM 0xFF 0xFE and reserved layer 00)
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0 && (buf[1] & 0x06) !== 0x00 && buf[1] !== 0xfe) {
    return true
  }
  return false
}

/** Reads off the main thread: a cloud file is downloaded by this read, and the app must keep running meanwhile.
 *  A file that cannot be read rejects, so the caller does not call it "not a recording". */
export async function sniffMediaFile(path: string): Promise<boolean> {
  const file = await open(path, 'r')
  try {
    const buf = Buffer.alloc(HEADER)
    // From the current position, which is the start of a file that was just opened.
    const { bytesRead } = await file.read(buf, 0, HEADER, null)
    return isAudioOrVideoMagic(buf.subarray(0, bytesRead))
  } finally {
    await file.close().catch(() => {})
  }
}

export const IMPORT_NOT_MEDIA = 'That file is not an audio or video recording.'
