import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync, inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'

const appDir = join(import.meta.dirname, '.')
const templatePath = join(appDir, 'manifest.template.json')
const PLACEHOLDERS = ['PRESENCE_APP_ID', 'VALID_DOMAIN', 'VERSION']
const APP_ID = '11111111-1111-4111-8111-111111111111'
const APP_ID_UPPER = 'AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE'
const VERSION = '1.2.3'
const DOMAIN = 'presence.example'
const SCHEMA = 'https://developer.microsoft.com/json-schemas/teams/v1.31/MicrosoftTeams.schema.json'
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

type Png = { width: number; height: number; pixels: Buffer }

function placeholderNames(text: string): string[] {
  return [...new Set([...text.matchAll(/\{\{([A-Z0-9_]+)\}\}/g)].map((match) => match[1]))].sort()
}

function pngUnfilter(filter: number, left: number, up: number, upLeft: number): number {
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
  throw new Error(`unknown PNG filter ${filter}`)
}

/** Independent PNG reader so icon assertions do not trust the generator's decoder. */
function readPng(bytes: Buffer): Png {
  expect(bytes.subarray(0, 8).equals(PNG_SIG)).toBe(true)
  let width = 0
  let height = 0
  let depth = 0
  let colorType = -1
  let interlace = -1
  const idat: Buffer[] = []
  let at = 8
  while (at + 8 <= bytes.length) {
    const length = bytes.readUInt32BE(at)
    const type = bytes.toString('latin1', at + 4, at + 8)
    const data = bytes.subarray(at + 8, at + 8 + length)
    const storedCrc = bytes.readUInt32BE(at + 8 + length)
    const typeBuf = Buffer.from(type, 'latin1')
    expect(storedCrc, type).toBe(crcOf(Buffer.concat([typeBuf, data])))
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      depth = data[8]
      colorType = data[9]
      interlace = data[12]
    } else if (type === 'IDAT') idat.push(data)
    else if (type === 'IEND') break
    at += 12 + length
  }
  expect(depth).toBe(8)
  expect(interlace).toBe(0)
  expect(colorType === 2 || colorType === 6).toBe(true)
  const channels = colorType === 6 ? 4 : 3
  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * channels
  const pixels = Buffer.alloc(width * height * 4)
  let prev = Buffer.alloc(stride)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)))
    for (let i = 0; i < stride; i++) {
      const left = i >= channels ? line[i - channels] : 0
      const up = prev[i]
      const upLeft = i >= channels ? prev[i - channels] : 0
      line[i] = (line[i] + pngUnfilter(filter, left, up, upLeft)) & 0xff
    }
    for (let x = 0; x < width; x++) {
      const source = x * channels
      const offset = (y * width + x) * 4
      pixels[offset] = line[source]
      pixels[offset + 1] = line[source + 1]
      pixels[offset + 2] = line[source + 2]
      pixels[offset + 3] = channels === 4 ? line[source + 3] : 255
    }
    prev = line
  }
  return { width, height, pixels }
}

function readStoredZip(bytes: Buffer): Map<string, Buffer> {
  let eocd = -1
  const min = Math.max(0, bytes.length - 22 - 65535)
  for (let i = bytes.length - 22; i >= min; i--) {
    if (bytes.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  expect(eocd).toBeGreaterThanOrEqual(0)
  const count = bytes.readUInt16LE(eocd + 10)
  let at = bytes.readUInt32LE(eocd + 16)
  const entries = new Map<string, Buffer>()
  for (let n = 0; n < count; n++) {
    expect(bytes.readUInt32LE(at)).toBe(0x02014b50)
    const method = bytes.readUInt16LE(at + 10)
    const crc = bytes.readUInt32LE(at + 16)
    const size = bytes.readUInt32LE(at + 20)
    const nameLen = bytes.readUInt16LE(at + 28)
    const extraLen = bytes.readUInt16LE(at + 30)
    const commentLen = bytes.readUInt16LE(at + 32)
    const localOff = bytes.readUInt32LE(at + 42)
    const name = bytes.toString('utf8', at + 46, at + 46 + nameLen)
    expect(method, name).toBe(0)
    expect(name.includes('\\'), name).toBe(false)
    expect(bytes.readUInt32LE(localOff)).toBe(0x04034b50)
    const localNameLen = bytes.readUInt16LE(localOff + 26)
    const localExtra = bytes.readUInt16LE(localOff + 28)
    const dataOff = localOff + 30 + localNameLen + localExtra
    const data = Buffer.from(bytes.subarray(dataOff, dataOff + size))
    expect(data.length).toBe(size)
    expect(crc >>> 0).toBe(crcOf(data))
    entries.set(name, data)
    at += 46 + nameLen + extraLen + commentLen
  }
  return entries
}

function crcOf(data: Buffer): number {
  // ISO-HDLC, independent of node:zlib so a bad stored crc fails here too.
  let crc = 0xffffffff
  for (const byte of data) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii')
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  typeBuf.copy(head, 4)
  const sum = Buffer.alloc(4)
  sum.writeUInt32BE(crcOf(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([head, data, sum])
}

/** Minimal 8-bit PNG used to prove the packager rejects a non-RGB layout. */
function solidPng(width: number, height: number, colorType: number): Buffer {
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 1
  const stride = width * channels
  const raw = Buffer.alloc(height * (stride + 1))
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = colorType
  return Buffer.concat([
    PNG_SIG,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0))
  ])
}

function isTextFile(name: string): boolean {
  return (
    name === '.gitignore' ||
    name.endsWith('.json') ||
    name.endsWith('.md') ||
    name.endsWith('.mjs') ||
    name.endsWith('.ts')
  )
}

function textFiles(dir: string): string[] {
  const found: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'dist' || entry.name === 'node_modules') continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) found.push(...textFiles(path))
    else if (isTextFile(entry.name)) found.push(path)
  }
  return found
}

function stagePackage(dir: string): void {
  mkdirSync(dir, { recursive: true })
  for (const name of ['manifest.template.json', 'package.mjs', 'color.png', 'outline.png']) {
    copyFileSync(join(appDir, name), join(dir, name))
  }
}

function runPackage(dir: string, overrides: Record<string, string | undefined>) {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete env[key]
    else env[key] = value
  }
  return spawnSync(process.execPath, [join(dir, 'package.mjs')], { env, encoding: 'utf8' })
}

const filledEnv = { PRESENCE_APP_ID: APP_ID, VERSION, VALID_DOMAIN: DOMAIN }

describe('teams app manifest template', () => {
  it('parses as JSON and lists only the three placeholders', () => {
    const text = readFileSync(templatePath, 'utf8')
    const manifest = JSON.parse(text) as {
      $schema: string
      manifestVersion: string
      bots: Array<{
        supportsCalling: boolean
        supportsVideo: boolean
        scopes: string[]
        commandLists?: unknown
        isNotificationOnly?: boolean
      }>
      authorization: { permissions: { resourceSpecific: Array<{ name: string; type: string }> } }
      name: { short: string }
      description: { short: string; full: string }
      webApplicationInfo: { id: string }
    }
    expect(placeholderNames(text)).toEqual(PLACEHOLDERS)
    expect(manifest.manifestVersion).toBe('1.31')
    expect(manifest.$schema).toBe(SCHEMA)
    expect(manifest.bots).toHaveLength(1)
    expect(manifest.bots[0].supportsCalling).toBe(true)
    expect(manifest.bots[0].supportsVideo).toBe(false)
    expect(manifest.bots[0].scopes).toEqual(['groupChat'])
    expect(manifest.bots[0].commandLists).toBeUndefined()
    expect(manifest.bots[0].isNotificationOnly).not.toBe(true)
    expect(manifest.authorization.permissions.resourceSpecific.map((item) => item.name)).toEqual([
      'Calls.JoinGroupCalls.Chat'
    ])
    expect(manifest.authorization.permissions.resourceSpecific.map((item) => item.type)).toEqual(['Application'])
    expect(text.includes('Calls.AccessMedia.Chat')).toBe(false)
    expect(text.includes('ChatMessage.Read.Chat')).toBe(false)
    expect(text.includes('OnlineMeetingNotification')).toBe(false)
    expect(manifest.name.short).toBe('Métis')
    expect(manifest.description.short.length).toBeLessThanOrEqual(80)
    expect(manifest.description.full.length).toBeLessThanOrEqual(4000)
    expect(manifest.description.short.toLowerCase()).toMatch(/tells? the room/)
    expect(manifest.description.short.toLowerCase()).toContain('no audio')
    expect(manifest.description.short.toLowerCase()).toContain('leaves when recording stops')
    expect(manifest.description.full).toContain('Teams')
    expect(manifest.description.full.toLowerCase()).toContain('tell the room')
    expect(manifest.description.full.toLowerCase()).toContain('captures no audio')
    expect(manifest.description.full.toLowerCase()).toContain('leaves when recording stops')
    expect(manifest.webApplicationInfo.id).toBe('{{PRESENCE_APP_ID}}')
    expect(EMAIL.test(text)).toBe(false)
  })

  it('has no email address in any text file under teams-app', () => {
    expect(existsSync(templatePath)).toBe(true)
    const files = textFiles(appDir)
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) {
      expect(EMAIL.test(readFileSync(file, 'utf8')), file).toBe(false)
    }
  })
})

describe('teams app icons', () => {
  it('color.png is a 192 square, outline.png is 32 white-on-transparent, logo-48.png is 48 and under 16KB', () => {
    const color = readPng(readFileSync(join(appDir, 'color.png')))
    const outline = readPng(readFileSync(join(appDir, 'outline.png')))
    const logoBytes = readFileSync(join(appDir, 'logo-48.png'))
    const logo = readPng(logoBytes)
    expect(color.width).toBe(192)
    expect(color.height).toBe(192)
    expect(outline.width).toBe(32)
    expect(outline.height).toBe(32)
    expect(logo.width).toBe(48)
    expect(logo.height).toBe(48)
    expect(logoBytes.length).toBeLessThan(16 * 1024)
    let opaque = 0
    let clear = 0
    for (let i = 0; i < outline.pixels.length; i += 4) {
      const alpha = outline.pixels[i + 3]
      if (alpha === 0) {
        clear += 1
        continue
      }
      opaque += 1
      expect(outline.pixels[i]).toBe(255)
      expect(outline.pixels[i + 1]).toBe(255)
      expect(outline.pixels[i + 2]).toBe(255)
    }
    expect(opaque).toBeGreaterThan(0)
    expect(clear).toBeGreaterThan(0)
  })

  it('build-icons.mjs re-runs to identical bytes and matches the committed icons', () => {
    const script = join(appDir, 'build-icons.mjs')
    expect(existsSync(script)).toBe(true)
    const first = mkdtempSync(join(tmpdir(), 'teams-icons-a-'))
    const second = mkdtempSync(join(tmpdir(), 'teams-icons-b-'))
    try {
      const runA = spawnSync(process.execPath, [script, first], { encoding: 'utf8' })
      const runB = spawnSync(process.execPath, [script, second], { encoding: 'utf8' })
      expect(runA.status).toBe(0)
      expect(runB.status).toBe(0)
      for (const name of ['color.png', 'outline.png', 'logo-48.png']) {
        const a = readFileSync(join(first, name))
        const b = readFileSync(join(second, name))
        expect(Buffer.compare(a, b)).toBe(0)
        expect(Buffer.compare(a, readFileSync(join(appDir, name)))).toBe(0)
      }
    } finally {
      rmSync(first, { recursive: true, force: true })
      rmSync(second, { recursive: true, force: true })
    }
  })
})

describe('teams app package', () => {
  it('refuses a missing app id and does not write a zip', () => {
    expect(existsSync(join(appDir, 'package.mjs'))).toBe(true)
    const dir = mkdtempSync(join(tmpdir(), 'teams-pkg-missing-'))
    try {
      stagePackage(dir)
      const result = runPackage(dir, { ...filledEnv, PRESENCE_APP_ID: undefined })
      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain('PRESENCE_APP_ID')
      expect(existsSync(join(dir, 'dist', 'metis-teams-app.zip'))).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('refuses a non-GUID app id and does not echo the value', () => {
    const dir = mkdtempSync(join(tmpdir(), 'teams-pkg-bad-'))
    const bad = 'not-a-guid'
    try {
      stagePackage(dir)
      const result = runPackage(dir, { ...filledEnv, PRESENCE_APP_ID: bad })
      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain('GUID')
      expect(`${result.stdout}${result.stderr}`.includes(bad)).toBe(false)
      expect(existsSync(join(dir, 'dist', 'metis-teams-app.zip'))).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('writes a stored zip of manifest.json, color.png and outline.png for a fictitious id', () => {
    const dir = mkdtempSync(join(tmpdir(), 'teams-pkg-ok-'))
    try {
      stagePackage(dir)
      const result = runPackage(dir, filledEnv)
      expect(result.status).toBe(0)
      expect(`${result.stdout}${result.stderr}`.includes(APP_ID)).toBe(false)
      const zipPath = join(dir, 'dist', 'metis-teams-app.zip')
      const entries = readStoredZip(readFileSync(zipPath))
      expect([...entries.keys()].sort()).toEqual(['color.png', 'manifest.json', 'outline.png'])
      expect(Buffer.compare(entries.get('color.png')!, readFileSync(join(dir, 'color.png')))).toBe(0)
      expect(Buffer.compare(entries.get('outline.png')!, readFileSync(join(dir, 'outline.png')))).toBe(0)
      const manifest = JSON.parse(entries.get('manifest.json')!.toString('utf8')) as {
        id: string
        version: string
        bots: Array<{ botId: string; supportsCalling: boolean }>
        validDomains: string[]
        webApplicationInfo: { id: string; resource: string }
        authorization: { permissions: { resourceSpecific: Array<{ name: string }> } }
        developer: { websiteUrl: string; privacyUrl: string; termsOfUseUrl: string }
      }
      const text = entries.get('manifest.json')!.toString('utf8')
      expect(text.includes('{{')).toBe(false)
      expect(manifest.id).toBe(APP_ID)
      expect(manifest.bots[0].botId).toBe(APP_ID)
      expect(manifest.webApplicationInfo.id).toBe(APP_ID)
      expect(manifest.webApplicationInfo.resource).toBe(`api://${APP_ID}`)
      expect(manifest.version).toBe(VERSION)
      expect(manifest.validDomains).toEqual([DOMAIN])
      expect(manifest.bots[0].supportsCalling).toBe(true)
      expect(manifest.authorization.permissions.resourceSpecific.map((item) => item.name)).toEqual([
        'Calls.JoinGroupCalls.Chat'
      ])
      expect(manifest.developer.websiteUrl).toBe(`https://${DOMAIN}/`)
      expect(manifest.developer.privacyUrl).toBe(`https://${DOMAIN}/privacy`)
      expect(manifest.developer.termsOfUseUrl).toBe(`https://${DOMAIN}/terms`)
      expect(EMAIL.test(text)).toBe(false)
      expect(existsSync(join(dir, 'dist', '.metis-teams-app.zip.partial'))).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects a cut-off header and a grayscale icon without a stack trace', () => {
    const dir = mkdtempSync(join(tmpdir(), 'teams-pkg-layout-'))
    const cutOff = Buffer.alloc(18)
    PNG_SIG.copy(cutOff, 0)
    cutOff.write('IHDR', 12, 'ascii')
    try {
      stagePackage(dir)
      for (const bytes of [cutOff, solidPng(192, 192, 0)]) {
        writeFileSync(join(dir, 'color.png'), bytes)
        const result = runPackage(dir, filledEnv)
        expect(result.status).not.toBe(0)
        expect(result.stderr).toContain('color.png')
        expect(result.stderr.includes('RangeError')).toBe(false)
        expect(`${result.stdout}${result.stderr}`.includes(APP_ID)).toBe(false)
        expect(existsSync(join(dir, 'dist', 'metis-teams-app.zip'))).toBe(false)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects a short png without writing a zip or echoing the app id', () => {
    const dir = mkdtempSync(join(tmpdir(), 'teams-pkg-short-'))
    try {
      stagePackage(dir)
      writeFileSync(join(dir, 'color.png'), PNG_SIG)
      const result = runPackage(dir, filledEnv)
      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain('color.png')
      expect(`${result.stdout}${result.stderr}`.includes(APP_ID)).toBe(false)
      expect(existsSync(join(dir, 'dist', 'metis-teams-app.zip'))).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects a missing version, a bad version, and a domain that is a URL', () => {
    const cases = [
      { env: { ...filledEnv, VERSION: undefined }, stderr: 'VERSION', secret: VERSION },
      { env: { ...filledEnv, VERSION: '1.2' }, stderr: 'VERSION', secret: '1.2' },
      { env: { ...filledEnv, VERSION: '01.2.3' }, stderr: 'VERSION', secret: '01.2.3' },
      {
        env: { ...filledEnv, VALID_DOMAIN: undefined },
        stderr: 'VALID_DOMAIN',
        secret: DOMAIN
      },
      {
        env: { ...filledEnv, VALID_DOMAIN: 'https://presence.example' },
        stderr: 'VALID_DOMAIN',
        secret: 'https://presence.example'
      }
    ]
    for (const item of cases) {
      const dir = mkdtempSync(join(tmpdir(), 'teams-pkg-env-'))
      try {
        stagePackage(dir)
        const result = runPackage(dir, item.env)
        expect(result.status).not.toBe(0)
        expect(result.stderr).toContain(item.stderr)
        expect(`${result.stdout}${result.stderr}`.includes(item.secret)).toBe(false)
        expect(existsSync(join(dir, 'dist', 'metis-teams-app.zip'))).toBe(false)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  })

  it('preserves an uppercase GUID and rejects a braced one without echoing it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'teams-pkg-upper-'))
    const braced = `{${APP_ID}}`
    try {
      stagePackage(dir)
      const ok = runPackage(dir, { ...filledEnv, PRESENCE_APP_ID: APP_ID_UPPER })
      expect(ok.status).toBe(0)
      const entries = readStoredZip(readFileSync(join(dir, 'dist', 'metis-teams-app.zip')))
      const manifest = JSON.parse(entries.get('manifest.json')!.toString('utf8')) as { id: string }
      expect(manifest.id).toBe(APP_ID_UPPER)
      expect(`${ok.stdout}${ok.stderr}`.includes(APP_ID_UPPER)).toBe(false)
      rmSync(join(dir, 'dist'), { recursive: true, force: true })
      const bad = runPackage(dir, { ...filledEnv, PRESENCE_APP_ID: braced })
      expect(bad.status).not.toBe(0)
      expect(bad.stderr).toContain('GUID')
      expect(`${bad.stdout}${bad.stderr}`.includes(braced)).toBe(false)
      expect(existsSync(join(dir, 'dist', 'metis-teams-app.zip'))).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('refuses a media RSC slipped into the template', () => {
    const dir = mkdtempSync(join(tmpdir(), 'teams-pkg-media-'))
    try {
      stagePackage(dir)
      const template = join(dir, 'manifest.template.json')
      const text = readFileSync(template, 'utf8').replace('Calls.JoinGroupCalls.Chat', 'Calls.AccessMedia.Chat')
      writeFileSync(template, text)
      const result = runPackage(dir, filledEnv)
      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain('Calls.AccessMedia')
      expect(`${result.stdout}${result.stderr}`.includes(APP_ID)).toBe(false)
      expect(existsSync(join(dir, 'dist', 'metis-teams-app.zip'))).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('writes the same zip bytes on a second run', () => {
    const dir = mkdtempSync(join(tmpdir(), 'teams-pkg-same-'))
    try {
      stagePackage(dir)
      const first = runPackage(dir, filledEnv)
      const zipPath = join(dir, 'dist', 'metis-teams-app.zip')
      const once = readFileSync(zipPath)
      const second = runPackage(dir, filledEnv)
      expect(first.status).toBe(0)
      expect(second.status).toBe(0)
      expect(Buffer.compare(once, readFileSync(zipPath))).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
