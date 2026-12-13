/**
 * Pure 16-bit mono PCM WAV encoder/decoder for dictation clip recovery (R15).
 * Zero Node I/O or Electron imports so it stays safe inside the dictation feature boundary.
 */

const WAV_HEADER_BYTES = 44

/** Encodes 16 kHz mono Float32 PCM chunks into a standard RIFF/WAVE 16-bit PCM buffer. */
export function encodePcm16Wav(chunks: readonly Float32Array[], sampleRate = 16_000): Uint8Array {
  let totalSamples = 0
  for (const chunk of chunks) totalSamples += chunk.length
  if (totalSamples === 0) return new Uint8Array(0)

  const dataBytes = totalSamples * 2
  const out = new Uint8Array(WAV_HEADER_BYTES + dataBytes)
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength)

  // RIFF chunk descriptor
  writeAscii(out, 0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  writeAscii(out, 8, 'WAVE')

  // fmt sub-chunk (PCM, mono, 16-bit)
  writeAscii(out, 12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)

  // data sub-chunk
  writeAscii(out, 36, 'data')
  view.setUint32(40, dataBytes, true)

  let offset = WAV_HEADER_BYTES
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i += 1) {
      const clamped = Math.max(-1, Math.min(1, chunk[i] ?? 0))
      const int16 = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff)
      view.setInt16(offset, int16, true)
      offset += 2
    }
  }

  return out
}

/** Decodes a 16-bit mono PCM WAV buffer back into normalized Float32Array samples in [-1, 1]. */
export function decodePcm16Wav(audio: Uint8Array): Float32Array {
  if (audio.byteLength < WAV_HEADER_BYTES) return new Float32Array(0)
  const view = new DataView(audio.buffer, audio.byteOffset, audio.byteLength)
  const isRiff =
    audio[0] === 0x52 &&
    audio[1] === 0x49 &&
    audio[2] === 0x46 &&
    audio[3] === 0x46 &&
    audio[8] === 0x57 &&
    audio[9] === 0x41 &&
    audio[10] === 0x56 &&
    audio[11] === 0x45

  let dataOffset = WAV_HEADER_BYTES
  let dataLength = audio.byteLength - WAV_HEADER_BYTES

  if (isRiff) {
    let pos = 12
    while (pos + 8 <= audio.byteLength) {
      const isData =
        audio[pos] === 0x64 && audio[pos + 1] === 0x61 && audio[pos + 2] === 0x74 && audio[pos + 3] === 0x61
      const chunkSize = view.getUint32(pos + 4, true)
      if (isData) {
        dataOffset = pos + 8
        dataLength = Math.min(chunkSize, audio.byteLength - dataOffset)
        break
      }
      pos += 8 + chunkSize + (chunkSize % 2)
    }
  } else {
    dataOffset = 0
    dataLength = audio.byteLength
  }

  const sampleCount = Math.floor(Math.max(0, dataLength) / 2)
  const samples = new Float32Array(sampleCount)
  for (let i = 0; i < sampleCount; i += 1) {
    const int16 = view.getInt16(dataOffset + i * 2, true)
    samples[i] = int16 < 0 ? int16 / 0x8000 : int16 / 0x7fff
  }
  return samples
}

function writeAscii(target: Uint8Array, offset: number, text: string): void {
  for (let i = 0; i < text.length; i += 1) {
    target[offset + i] = text.charCodeAt(i)
  }
}
