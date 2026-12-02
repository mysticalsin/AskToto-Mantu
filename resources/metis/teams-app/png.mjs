import { deflateSync, inflateSync } from 'node:zlib'
import { crc32 } from './crc32.mjs'

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/**
 * @param {number} filter
 * @param {number} left
 * @param {number} up
 * @param {number} upLeft
 * @returns {number}
 */
function predict(filter, left, up, upLeft) {
  if (filter === 0) return 0
  if (filter === 1) return left
  if (filter === 2) return up
  if (filter === 3) return (left + up) >> 1
  if (filter === 4) {
    const paeth = left + up - upLeft
    const pa = Math.abs(paeth - left)
    const pb = Math.abs(paeth - up)
    const pc = Math.abs(paeth - upLeft)
    if (pa <= pb && pa <= pc) return left
    return pb <= pc ? up : upLeft
  }
  throw new Error(`unsupported PNG filter ${filter}`)
}

/**
 * @param {string} type
 * @param {Buffer} data
 * @returns {Buffer}
 */
function chunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii')
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  typeBuf.copy(head, 4)
  const sum = Buffer.alloc(4)
  sum.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([head, data, sum])
}

/**
 * Decode an 8-bit RGB or RGBA PNG. Ancillary chunks are ignored. Interlace is rejected.
 * @param {Buffer} bytes
 * @returns {{ width: number, height: number, colorType: number, pixels: Buffer }}
 */
export function decodePng(bytes) {
  if (bytes.length < 8 || !bytes.subarray(0, 8).equals(SIG)) throw new Error('not a png')
  let width = 0
  let height = 0
  let depth = -1
  let colorType = -1
  let interlace = -1
  /** @type {Buffer[]} */
  const idat = []
  let at = 8
  while (at + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(at)
    if (at + 12 + length > bytes.length) throw new Error('truncated png')
    const type = bytes.toString('ascii', at + 4, at + 8)
    const data = bytes.subarray(at + 8, at + 8 + length)
    const stored = bytes.readUInt32BE(at + 8 + length)
    const actual = crc32(Buffer.concat([Buffer.from(type, 'ascii'), data]))
    if (stored !== actual) throw new Error(`bad png crc ${type}`)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      depth = data[8]
      colorType = data[9]
      interlace = data[12]
    } else if (type === 'IDAT') {
      idat.push(data)
    } else if (type === 'IEND') {
      break
    }
    at += 12 + length
  }
  if (depth !== 8 || interlace !== 0 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`unsupported png ${width}x${height} depth ${depth} color ${colorType}`)
  }
  const channels = colorType === 6 ? 4 : 3
  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * channels
  if (raw.length !== height * (stride + 1)) throw new Error('png inflated size mismatch')
  const pixels = Buffer.alloc(stride * height)
  let prev = Buffer.alloc(stride)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)))
    for (let i = 0; i < stride; i++) {
      const left = i >= channels ? line[i - channels] : 0
      const up = prev[i]
      const upLeft = i >= channels ? prev[i - channels] : 0
      line[i] = (line[i] + predict(filter, left, up, upLeft)) & 0xff
    }
    line.copy(pixels, y * stride)
    prev = line
  }
  return { width, height, colorType, pixels }
}

/**
 * Encode an 8-bit RGB (colorType 2) or RGBA (colorType 6) PNG. Filter None, fixed deflate.
 * @param {number} width
 * @param {number} height
 * @param {Buffer} pixels
 * @param {2 | 6} colorType
 * @returns {Buffer}
 */
export function encodePng(width, height, pixels, colorType) {
  const channels = colorType === 6 ? 4 : 3
  const stride = width * channels
  if (pixels.length !== stride * height) throw new Error('png pixel length')
  const raw = Buffer.alloc(height * (stride + 1))
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0
    pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = colorType
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0
  const idat = deflateSync(raw, { level: 9 })
  return Buffer.concat([SIG, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))])
}

/**
 * Area-average resize. Coverage weights are integers, so the same source always yields the same bytes.
 * @param {Buffer} src
 * @param {number} sw
 * @param {number} sh
 * @param {number} dw
 * @param {number} dh
 * @param {number} channels
 * @returns {Buffer}
 */
export function resizeArea(src, sw, sh, dw, dh, channels) {
  if (sw < 1 || sh < 1 || dw < 1 || dh < 1) throw new Error('resize size')
  if (src.length !== sw * sh * channels) throw new Error('resize buffer')
  const dst = Buffer.alloc(dw * dh * channels)
  for (let y = 0; y < dh; y++) {
    const y0 = y * sh
    const y1 = y0 + sh
    const iy0 = Math.floor(y0 / dh)
    const iy1 = Math.min(sh, Math.ceil(y1 / dh))
    for (let x = 0; x < dw; x++) {
      const x0 = x * sw
      const x1 = x0 + sw
      const ix0 = Math.floor(x0 / dw)
      const ix1 = Math.min(sw, Math.ceil(x1 / dw))
      const acc = new Array(channels).fill(0)
      let cover = 0
      for (let sy = iy0; sy < iy1; sy++) {
        const top = sy * dh
        const yOverlap = Math.min(top + dh, y1) - Math.max(top, y0)
        if (yOverlap <= 0) continue
        const row = sy * sw
        for (let sx = ix0; sx < ix1; sx++) {
          const left = sx * dw
          const xOverlap = Math.min(left + dw, x1) - Math.max(left, x0)
          if (xOverlap <= 0) continue
          const weight = xOverlap * yOverlap
          const offset = (row + sx) * channels
          for (let c = 0; c < channels; c++) acc[c] += src[offset + c] * weight
          cover += weight
        }
      }
      if (cover <= 0) throw new Error('resize coverage')
      const half = Math.floor(cover / 2)
      const out = (y * dw + x) * channels
      for (let c = 0; c < channels; c++) dst[out + c] = Math.floor((acc[c] + half) / cover)
    }
  }
  return dst
}
