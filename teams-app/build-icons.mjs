import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { decodePng, encodePng, resizeArea } from './png.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const sourcePath = join(here, '..', 'build', 'icon.png')
const outDir = process.argv[2] ?? here

// build/icon.png is 8-bit RGB with no alpha and no tRNS. Outline alpha is luma:
// the near-black field (luma <= 16) is transparent, and brighter pixels stay white.
const LUMA_CLEAR = 16
const ALPHA_SNAP = 8

/**
 * @param {number} red
 * @param {number} green
 * @param {number} blue
 * @returns {number}
 */
function luma(red, green, blue) {
  return (54 * red + 183 * green + 19 * blue) >> 8
}

/**
 * @param {Buffer} rgb
 * @returns {Buffer}
 */
function alphaFromLuma(rgb) {
  const alpha = Buffer.alloc(rgb.length / 3)
  for (let i = 0, p = 0; i < alpha.length; i++, p += 3) {
    const y = luma(rgb[p], rgb[p + 1], rgb[p + 2])
    alpha[i] = y <= LUMA_CLEAR ? 0 : y
  }
  return alpha
}

/**
 * @param {Buffer} alpha
 * @returns {Buffer}
 */
function whiteOnClear(alpha) {
  const rgba = Buffer.alloc(alpha.length * 4)
  for (let i = 0; i < alpha.length; i++) {
    const a = alpha[i] < ALPHA_SNAP ? 0 : alpha[i]
    const o = i * 4
    rgba[o] = 255
    rgba[o + 1] = 255
    rgba[o + 2] = 255
    rgba[o + 3] = a
  }
  return rgba
}

const decoded = decodePng(readFileSync(sourcePath))
if (decoded.colorType !== 2) throw new Error('build/icon.png must be opaque RGB')
const color = resizeArea(decoded.pixels, decoded.width, decoded.height, 192, 192, 3)
const logo = resizeArea(decoded.pixels, decoded.width, decoded.height, 48, 48, 3)
const alpha = alphaFromLuma(decoded.pixels)
const small = resizeArea(alpha, decoded.width, decoded.height, 32, 32, 1)
const outline = whiteOnClear(small)
const logoBytes = encodePng(48, 48, logo, 2)
if (logoBytes.length >= 16 * 1024) throw new Error(`logo-48.png is ${logoBytes.length} bytes`)

mkdirSync(outDir, { recursive: true })
writeFileSync(join(outDir, 'color.png'), encodePng(192, 192, color, 2))
writeFileSync(join(outDir, 'outline.png'), encodePng(32, 32, outline, 6))
writeFileSync(join(outDir, 'logo-48.png'), logoBytes)
