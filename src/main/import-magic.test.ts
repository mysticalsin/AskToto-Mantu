import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isAudioOrVideoMagic, sniffMediaFile } from './import-magic'

function bytes(...hex: number[]): Uint8Array {
  return Uint8Array.from(hex)
}

describe('isAudioOrVideoMagic', () => {
  it('admits common audio and video containers', () => {
    const riff = Buffer.alloc(12)
    riff.write('RIFF', 0)
    riff.write('WAVE', 8)
    expect(isAudioOrVideoMagic(riff)).toBe(true)

    const ftyp = Buffer.alloc(8)
    ftyp.write('ftyp', 4)
    expect(isAudioOrVideoMagic(ftyp)).toBe(true)

    expect(isAudioOrVideoMagic(Buffer.from('ID3\x04\x00'))).toBe(true)
    expect(isAudioOrVideoMagic(Buffer.from('fLaC'))).toBe(true)
    expect(isAudioOrVideoMagic(Buffer.from('OggS'))).toBe(true)
    expect(isAudioOrVideoMagic(Buffer.from('#!AMR\n'))).toBe(true)
    expect(isAudioOrVideoMagic(bytes(0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0))).toBe(true)
    expect(isAudioOrVideoMagic(bytes(0xff, 0xfb, 0x90, 0x00))).toBe(true)
    // Additional audio/video containers (Apple CAF, AVI, WavPack, APE, AU, AC-3, MPEG-TS, QuickTime moov, DSS)
    expect(isAudioOrVideoMagic(Buffer.from('caff\x00\x01\x00\x00'))).toBe(true)
    const avi = Buffer.alloc(12)
    avi.write('RIFF', 0)
    avi.write('AVI ', 8)
    expect(isAudioOrVideoMagic(avi)).toBe(true)
    expect(isAudioOrVideoMagic(Buffer.from('wvpk\x00\x00'))).toBe(true)
    expect(isAudioOrVideoMagic(Buffer.from('MAC \x00\x00'))).toBe(true)
    expect(isAudioOrVideoMagic(Buffer.from('.snd\x00\x00'))).toBe(true)
    expect(isAudioOrVideoMagic(bytes(0x0b, 0x77, 0x00, 0x00))).toBe(true)
    const ts = Buffer.alloc(192)
    ts[0] = 0x47
    ts[188] = 0x47
    expect(isAudioOrVideoMagic(ts)).toBe(true)
    const moov = Buffer.alloc(8)
    moov.write('moov', 4)
    expect(isAudioOrVideoMagic(moov)).toBe(true)
    expect(isAudioOrVideoMagic(Buffer.from('\x02ds2\x00\x00'))).toBe(true)
  })

  it('admits raw ADTS AAC sync frames while still rejecting UTF-16LE BOM and non-audio bytes', () => {
    expect(isAudioOrVideoMagic(bytes(0xff, 0xf1, 0x50, 0x80))).toBe(true)
    expect(isAudioOrVideoMagic(bytes(0xff, 0xf9, 0x50, 0x80))).toBe(true)
    expect(isAudioOrVideoMagic(bytes(0xff, 0xf0, 0x50, 0x80))).toBe(true)
    expect(isAudioOrVideoMagic(bytes(0xff, 0xf8, 0x50, 0x80))).toBe(true)
    expect(isAudioOrVideoMagic(bytes(0xff, 0xfe, 0x48, 0x00))).toBe(false)
    expect(isAudioOrVideoMagic(bytes(0xff, 0xe0, 0x00, 0x00))).toBe(false)
    expect(isAudioOrVideoMagic(bytes(0xff, 0x00, 0x12, 0x34))).toBe(false)
  })

  it('refuses executables, HTML, PDF, and empty blobs', () => {
    expect(isAudioOrVideoMagic(Buffer.from('MZ\x90\x00'))).toBe(false)
    expect(isAudioOrVideoMagic(Buffer.from('\x7fELF'))).toBe(false)
    expect(isAudioOrVideoMagic(Buffer.from('%PDF-1.7'))).toBe(false)
    expect(isAudioOrVideoMagic(Buffer.from('<!DOCTYPE html>'))).toBe(false)
    expect(isAudioOrVideoMagic(Buffer.from('<script>'))).toBe(false)
    expect(isAudioOrVideoMagic(Buffer.from(''))).toBe(false)
  })
})

describe('sniffMediaFile', () => {
  it('reads the on-disk header, not the extension', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'import-magic-'))
    try {
      const wav = join(dir, 'notes.exe')
      const riff = Buffer.alloc(12)
      riff.write('RIFF', 0)
      riff.write('WAVE', 8)
      await writeFile(wav, riff)
      expect(await sniffMediaFile(wav)).toBe(true)

      const html = join(dir, 'interview.mp3')
      await writeFile(html, '<!DOCTYPE html><script>alert(1)</script>')
      expect(await sniffMediaFile(html)).toBe(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
