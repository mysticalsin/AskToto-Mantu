/**
 * Zero-dependency ISO/IEC 18004 QR Code (Versions 1-4, Byte Mode, ECC Level L) SVG encoder.
 * Handles up to 78 UTF-8 bytes, sufficient for local Wi-Fi companion URLs with pairing PINs.
 */

interface QrVersionSpec {
  version: number
  size: number
  dataCodewords: number
  ecCodewords: number
  alignCenter: number | null
}

const VERSIONS: readonly QrVersionSpec[] = [
  { version: 1, size: 21, dataCodewords: 19, ecCodewords: 7, alignCenter: null },
  { version: 2, size: 25, dataCodewords: 34, ecCodewords: 10, alignCenter: 18 },
  { version: 3, size: 29, dataCodewords: 55, ecCodewords: 15, alignCenter: 22 },
  { version: 4, size: 33, dataCodewords: 80, ecCodewords: 20, alignCenter: 26 }
]

// Format info for ECC Level L (01) + Mask 0 (000): BCH(15,5) XOR 0x5412 = 0x77C4
const FORMAT_BITS_L_MASK0 = 0x77c4

function gfMul(a: number, b: number): number {
  let res = 0
  let x = a
  let y = b
  while (y > 0) {
    if (y & 1) res ^= x
    x <<= 1
    if (x & 0x100) x ^= 0x11d
    y >>= 1
  }
  return res
}

function rsGeneratorPoly(degree: number): number[] {
  let poly = [1]
  let root = 1
  for (let i = 0; i < degree; i++) {
    const next = new Array<number>(poly.length + 1).fill(0)
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]
      next[j + 1] ^= gfMul(poly[j], root)
    }
    poly = next
    root = gfMul(root, 2)
  }
  return poly
}

function rsRemainder(data: readonly number[], ecCount: number): number[] {
  const gen = rsGeneratorPoly(ecCount)
  const rem = new Array<number>(ecCount).fill(0)
  for (const byte of data) {
    const factor = byte ^ rem.shift()!
    rem.push(0)
    for (let i = 0; i < ecCount; i++) {
      rem[i] ^= gfMul(gen[i + 1], factor)
    }
  }
  return rem
}

function encodeDataCodewords(bytes: Uint8Array, spec: QrVersionSpec): number[] {
  const bits: number[] = []
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1)
  }
  pushBits(0b0100, 4) // Byte mode
  pushBits(bytes.length, 8) // Char count (versions 1..9)
  for (const b of bytes) pushBits(b, 8)

  const capacityBits = spec.dataCodewords * 8
  const terminator = Math.min(4, capacityBits - bits.length)
  for (let i = 0; i < terminator; i++) bits.push(0)
  while (bits.length % 8 !== 0) bits.push(0)

  const codewords: number[] = []
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j]
    codewords.push(byte)
  }
  const padBytes = [0xec, 0x11]
  let padIdx = 0
  while (codewords.length < spec.dataCodewords) {
    codewords.push(padBytes[padIdx++ % 2])
  }
  return codewords
}

function buildMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text)
  const spec = VERSIONS.find((v) => bytes.length <= v.dataCodewords - 2)
  if (!spec) {
    throw new Error(`QR payload exceeds 78-byte limit (${bytes.length} bytes)`)
  }

  const size = spec.size
  const dark: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false))
  const reserved: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false))

  const setFn = (r: number, c: number, isDark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return
    dark[r][c] = isDark
    reserved[r][c] = true
  }

  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
        const border = dr === 0 || dr === 6 || dc === 0 || dc === 6
        const core = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4
        setFn(top + dr, left + dc, inOuter && (border || core))
      }
    }
  }

  drawFinder(0, 0)
  drawFinder(0, size - 7)
  drawFinder(size - 7, 0)

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFn(6, i, i % 2 === 0)
    setFn(i, 6, i % 2 === 0)
  }

  // Alignment pattern for versions 2..4
  if (spec.alignCenter !== null) {
    const center = spec.alignCenter
    for (let dr = -2; dr <= 2; dr++) {
      for (let dc = -2; dc <= 2; dc++) {
        const isDark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1
        setFn(center + dr, center + dc, isDark)
      }
    }
  }

  // Reserve format areas + fixed dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFn(8, i, false)
      setFn(i, 8, false)
    }
  }
  for (let i = 0; i < 8; i++) setFn(8, size - 1 - i, false)
  for (let i = 0; i < 7; i++) setFn(size - 1 - i, 8, false)
  setFn(4 * spec.version + 9, 8, true)

  // Build data + EC bitstream
  const data = encodeDataCodewords(bytes, spec)
  const allCodewords = [...data, ...rsRemainder(data, spec.ecCodewords)]
  let bitIndex = 0
  const totalBits = allCodewords.length * 8

  // Place bits in zig-zag columns from right to left, skipping column 6
  let upward = true
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step
      for (const offset of [0, 1]) {
        const c = right - offset
        if (reserved[r][c]) continue
        let bit = false
        if (bitIndex < totalBits) {
          bit = ((allCodewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1) === 1
          bitIndex += 1
        }
        // Apply mask 0: (r + c) % 2 === 0
        dark[r][c] = (r + c) % 2 === 0 ? !bit : bit
      }
    }
    upward = !upward
  }

  // Write format info bits (MSB = bit 14)
  const fBit = (idx: number) => ((FORMAT_BITS_L_MASK0 >>> idx) & 1) === 1
  const topLeftRow = [0, 1, 2, 3, 4, 5, 7, 8]
  for (let i = 0; i < 8; i++) dark[8][topLeftRow[i]] = fBit(14 - i)
  const topLeftCol = [7, 5, 4, 3, 2, 1, 0]
  for (let i = 0; i < 7; i++) dark[topLeftCol[i]][8] = fBit(6 - i)
  for (let i = 0; i < 7; i++) dark[size - 1 - i][8] = fBit(14 - i)
  for (let i = 0; i < 8; i++) dark[8][size - 8 + i] = fBit(7 - i)

  return dark
}

export function encodeQrMatrix(text: string): boolean[][] {
  return buildMatrix(text)
}

export function generateQrSvg(text: string, quietZone = 4): string {
  const matrix = buildMatrix(text)
  const n = matrix.length
  const total = n + quietZone * 2
  const parts: string[] = []
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (matrix[r][c]) {
        parts.push(`M${c + quietZone},${r + quietZone}h1v1h-1z`)
      }
    }
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" ` +
    `role="img" aria-label="Phone companion pairing QR code" shape-rendering="crispEdges">` +
    `<rect width="${total}" height="${total}" fill="#ffffff"/>` +
    `<path d="${parts.join('')}" fill="#111111"/>` +
    `</svg>`
  )
}
