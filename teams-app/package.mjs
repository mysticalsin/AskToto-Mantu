import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// This file is copied on its own by the package test, so the zip writer stays inlined.
const here = dirname(fileURLToPath(import.meta.url))
const GUID = /^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$/
const SEMVER = /^([0-9]|[1-9]+[0-9]*)\.([0-9]|[1-9]+[0-9]*)\.([0-9]|[1-9]+[0-9]*)$/
const HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const FORBIDDEN = ['Calls.AccessMedia', 'ChatMessage.Read', 'OnlineMeetingNotification']
const DOS_DATE = 0x0021
const CRC_TABLE = new Uint32Array(256)
for (let n = 0; n < 256; n++) {
  let crc = n
  for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1
  CRC_TABLE[n] = crc >>> 0
}

/**
 * @param {Buffer} data
 * @returns {number}
 */
function crc32(data) {
  let crc = 0xffffffff
  for (let i = 0; i < data.length; i++) crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

/**
 * Stored zip. Names are flat files, the timestamp is fixed, and method is 0.
 * @param {Array<{ name: string, data: Buffer }>} entries
 * @returns {Buffer}
 */
function storedZip(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const entry of entries) {
    if (entry.name.includes('\\') || entry.name.includes('..') || entry.name.endsWith('/')) {
      fail('zip entry name is not a file')
    }
    const name = Buffer.from(entry.name, 'utf8')
    const crc = crc32(entry.data)
    const size = entry.data.length
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 6)
    local.writeUInt16LE(0, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(DOS_DATE, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(size, 18)
    local.writeUInt32LE(size, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    locals.push(Buffer.concat([local, name, entry.data]))
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0, 8)
    central.writeUInt16LE(0, 10)
    central.writeUInt16LE(0, 12)
    central.writeUInt16LE(DOS_DATE, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(size, 20)
    central.writeUInt32LE(size, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    centrals.push(Buffer.concat([central, name]))
    offset += 30 + name.length + size
  }
  const centralDir = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralDir.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)
  return Buffer.concat([...locals, centralDir, eocd])
}

/**
 * @param {string} message
 * @returns {never}
 */
function fail(message) {
  process.stderr.write(`${message}\n`)
  process.exit(1)
}

/**
 * @param {string} name
 * @returns {string}
 */
function envValue(name) {
  const value = process.env[name]
  if (value === undefined || value.length === 0) fail(`${name} is required`)
  if (value.includes('{{') || value.includes('}}') || /[\u0000-\u001f]/.test(value)) {
    fail(`${name} is not usable`)
  }
  return value
}

/**
 * @param {boolean} condition
 * @param {string} message
 * @returns {void}
 */
function need(condition, message) {
  if (!condition) fail(message)
}

const appId = envValue('PRESENCE_APP_ID')
if (!GUID.test(appId)) fail('PRESENCE_APP_ID is not GUID-shaped')
const version = envValue('VERSION')
if (!SEMVER.test(version)) fail('VERSION is not a three-part number')
const domain = envValue('VALID_DOMAIN')
if (!HOST.test(domain) || domain.length > 253) fail('VALID_DOMAIN is not a hostname')

let filled
try {
  filled = readFileSync(join(here, 'manifest.template.json'), 'utf8')
} catch {
  fail('manifest.template.json is missing')
}
for (const [name, value] of [
  ['PRESENCE_APP_ID', appId],
  ['VERSION', version],
  ['VALID_DOMAIN', domain]
]) {
  const token = `{{${name}}}`
  if (!filled.includes(token)) fail(`template is missing ${token}`)
  filled = filled.split(token).join(value)
}
if (filled.includes('{{') || filled.includes('}}')) fail('unresolved placeholder')
for (const name of FORBIDDEN) {
  if (filled.includes(name)) fail(`manifest must not request ${name}`)
}

/** @type {Record<string, any>} */
let manifest
try {
  manifest = JSON.parse(filled)
} catch {
  fail('manifest is not JSON')
}

need(manifest.manifestVersion === '1.31', 'manifestVersion must be 1.31')
need(manifest.version === version, 'version was not filled')
need(manifest.id === appId && GUID.test(manifest.id), 'id is not the app id')
need(typeof manifest.name?.short === 'string', 'name.short is missing')
need(manifest.name.short.length > 0 && manifest.name.short.length <= 30, 'name.short length')
need(manifest.name.full === undefined || manifest.name.full.length <= 100, 'name.full length')
need(typeof manifest.description?.short === 'string', 'description.short is missing')
need(manifest.description.short.length > 0 && manifest.description.short.length <= 80, 'description.short length')
need(typeof manifest.description?.full === 'string', 'description.full is missing')
need(manifest.description.full.length > 0 && manifest.description.full.length <= 4000, 'description.full length')
need(manifest.icons?.color === 'color.png', 'icons.color must be color.png')
need(manifest.icons?.outline === 'outline.png', 'icons.outline must be outline.png')
need(/^#[0-9a-fA-F]{6}$/.test(manifest.accentColor ?? ''), 'accentColor is invalid')
need(typeof manifest.developer?.name === 'string', 'developer.name is missing')
need(manifest.developer.name.length > 0 && manifest.developer.name.length <= 32, 'developer.name length')
const website = `https://${domain}/`
need(manifest.developer.websiteUrl === website, 'websiteUrl was not filled from the domain')
need(manifest.developer.privacyUrl === `${website}privacy`, 'privacyUrl was not filled from the domain')
need(manifest.developer.termsOfUseUrl === `${website}terms`, 'termsOfUseUrl was not filled from the domain')
need(Array.isArray(manifest.bots) && manifest.bots.length === 1, 'exactly one bot is required')
const bot = manifest.bots[0]
need(bot.botId === appId && GUID.test(bot.botId), 'botId is not the app id')
need(Array.isArray(bot.scopes) && bot.scopes.length === 1, 'bot scope must be groupChat')
need(bot.scopes[0] === 'groupChat', 'bot scope must be groupChat')
need(bot.supportsCalling === true, 'supportsCalling must be true')
need(bot.supportsVideo === false, 'supportsVideo must be false')
need(bot.commandLists === undefined, 'command lists are not allowed')
need(bot.isNotificationOnly !== true, 'notification-only bots cannot call')
need(Array.isArray(manifest.validDomains) && manifest.validDomains.length === 1, 'validDomains length')
need(manifest.validDomains[0] === domain, 'validDomains must be the one domain')
need(manifest.webApplicationInfo?.id === appId, 'webApplicationInfo.id must be the app id')
need(manifest.webApplicationInfo.resource === `api://${appId}`, 'resource must be api://<app id>')
const rsc = manifest.authorization?.permissions?.resourceSpecific
need(Array.isArray(rsc) && rsc.length === 1, 'RSC list must have one entry')
need(rsc[0].name === 'Calls.JoinGroupCalls.Chat', 'RSC must be Calls.JoinGroupCalls.Chat')
need(rsc[0].type === 'Application', 'RSC type must be Application')

/**
 * @param {string} name
 * @param {Buffer} bytes
 * @param {number} width
 * @param {number} height
 * @param {number[]} colorTypes
 * @returns {void}
 */
function assertPng(name, bytes, width, height, colorTypes) {
  if (bytes.length < 8 || !bytes.subarray(0, 8).equals(PNG_SIG)) fail(`${name} is not a png`)
  let at = 8
  let sawHeader = false
  let sawEnd = false
  while (at + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(at)
    if (at + 12 + length > bytes.length) fail(`${name} is truncated`)
    const type = bytes.toString('ascii', at + 4, at + 8)
    const data = bytes.subarray(at + 8, at + 8 + length)
    const stored = bytes.readUInt32BE(at + 8 + length)
    const actual = crc32(Buffer.concat([Buffer.from(type, 'ascii'), data]))
    if (stored !== actual) fail(`${name} has a bad png checksum`)
    if (type === 'IHDR') {
      const sizeOk = data.length >= 13 && data.readUInt32BE(0) === width && data.readUInt32BE(4) === height
      const layoutOk = data[8] === 8 && data[10] === 0 && data[11] === 0 && data[12] === 0
      if (!sizeOk) fail(`${name} has the wrong size`)
      if (!layoutOk || !colorTypes.includes(data[9])) fail(`${name} has an unsupported png layout`)
      sawHeader = true
    } else if (type === 'IEND') {
      sawEnd = true
      break
    }
    at += 12 + length
  }
  if (!sawHeader || !sawEnd) fail(`${name} is not a complete png`)
}

/**
 * @param {string} name
 * @param {number} width
 * @param {number} height
 * @param {number[]} colorTypes
 * @returns {Buffer}
 */
function readPng(name, width, height, colorTypes) {
  /** @type {Buffer | undefined} */
  let bytes
  try {
    bytes = readFileSync(join(here, name))
  } catch {
    fail(`${name} is missing`)
  }
  if (!bytes) fail(`${name} is missing`)
  assertPng(name, bytes, width, height, colorTypes)
  return bytes
}

const color = readPng('color.png', 192, 192, [2, 6])
const outline = readPng('outline.png', 32, 32, [6])
const zip = storedZip([
  { name: 'color.png', data: color },
  { name: 'manifest.json', data: Buffer.from(filled, 'utf8') },
  { name: 'outline.png', data: outline }
])
const dist = join(here, 'dist')
mkdirSync(dist, { recursive: true })
const finalPath = join(dist, 'metis-teams-app.zip')
const tempPath = join(dist, '.metis-teams-app.zip.partial')
writeFileSync(tempPath, zip)
renameSync(tempPath, finalPath)
process.stdout.write('wrote dist/metis-teams-app.zip\n')
