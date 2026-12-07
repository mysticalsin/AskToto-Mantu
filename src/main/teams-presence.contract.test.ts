import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { TEAMS_NOTICE_TEXT } from '@shared/teams-chat-notice'
import { readModuleSource } from '../test-helpers/module-source'

/**
 * Pins the presence routes, request fields, states, memo, logo, and RSC list across the
 * service and the Teams package. The shared desktop module is compared when it resolves.
 * This export does not include teams-join-2, so that module is absent here.
 */
const repoRoot = join(__dirname, '..', '..')
const srcRoot = join(repoRoot, 'src')

const PLAN_STATES = [
  'announced',
  'already',
  'joining',
  'refused',
  'busy',
  'rate_limited',
  'disabled',
  'unavailable',
  'left',
  'not_joined'
] as const

const PLAN_ROUTES = [
  '/v1/presence/join',
  '/v1/presence/leave',
  '/v1/presence/callback',
  '/api/messages',
  '/v1/presence/health'
] as const

const DESKTOP_ROUTES = ['/v1/presence/join', '/v1/presence/leave'] as const
const JOIN_FIELDS = ['threadId', 'joinWebUrl', 'requestId'] as const
const LEAVE_FIELDS = ['threadId', 'requestId'] as const
const REFUSED = ['not_member', 'tenant', 'scope'] as const
const JOIN_SCHEMAS = ['joinBodySchema', 'PresenceJoinRequestSchema'] as const
const LEAVE_SCHEMAS = ['leaveBodySchema', 'PresenceLeaveRequestSchema'] as const
const RSC = ['Application:Calls.JoinGroupCalls.Chat']

const CALLING = new RegExp(
  [
    '/communications/calls',
    '/communications/onlineMeetings',
    '\\bjoinMeeting\\b',
    'Calls\\.JoinGroupCall',
    'Calls\\.InitiateGroupCall',
    'OnlineMeetings\\.ReadWrite'
  ].join('|')
)
const DESKTOP_FORBIDDEN = /\/v1\/presence\/callback|\/api\/messages/
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const SERVICE_SHAPE = `
export const PRESENCE_MEMO_TEXT = 'Notice sentence.'
export const joinBodySchema = z.strictObject({
  threadId: threadIdSchema,
  joinWebUrl: joinWebUrlSchema,
  requestId: z.string().uuid()
})
export const leaveBodySchema = z.strictObject({
  threadId: threadIdSchema,
  requestId: z.string().uuid()
})
export const presenceStateSchema = z.enum([
  'announced',
  'already',
  'left'
])
`

const DESKTOP_SHAPE = `
export const PRESENCE_STATES = [
  'announced',
  'already',
  'left'
] as const
export const PresenceJoinRequestSchema = z
  .object({
    threadId: ThreadIdSchema,
    joinWebUrl: JoinWebUrlSchema,
    requestId: RequestIdSchema
  })
  .strict()
export const PresenceLeaveRequestSchema = z
  .object({
    threadId: ThreadIdSchema,
    requestId: RequestIdSchema
  })
  .strict()
`

interface Consent {
  name: string
  type: string
}

interface SourceText {
  file: string
  text: string
}

function exportAt(source: string, name: string): number {
  const marker = `export const ${name}`
  let from = 0
  while (from < source.length) {
    const at = source.indexOf(marker, from)
    if (at < 0) return -1
    const next = source[at + marker.length] ?? ''
    if (!/[A-Za-z0-9_]/.test(next)) return at
    from = at + marker.length
  }
  return -1
}

function sliceBrackets(source: string, openAt: number, open: string, close: string): string {
  let depth = 0
  let quote: string | null = null
  for (let i = openAt; i < source.length; i++) {
    const ch = source[i]
    if (quote) {
      if (ch === '\\') {
        i += 1
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch
      continue
    }
    if (ch === '/' && source[i + 1] === '/') {
      const end = source.indexOf('\n', i)
      i = end === -1 ? source.length : end
      continue
    }
    if (ch === open) depth += 1
    if (ch === close) {
      depth -= 1
      if (depth === 0) return source.slice(openAt + 1, i)
    }
  }
  throw new Error('unbalanced brackets')
}

function stringsIn(source: string, name: string): string[] | null {
  const at = exportAt(source, name)
  if (at < 0) return null
  const window = source.slice(at, at + name.length + 80)
  const relativeIndex = window.indexOf('[')
  if (relativeIndex < 0) return null
  const body = sliceBrackets(source, at + relativeIndex, '[', ']')
  return [...body.matchAll(/'([^'\\]*)'/g)].map((match) => match[1])
}

function embeddedLogoPng(source: string): Buffer {
  const marker = 'const LOGO_PNG_BASE64_PARTS'
  const at = source.indexOf(marker)
  if (at < 0) throw new Error('LOGO_PNG_BASE64_PARTS is missing')
  const window = source.slice(at, at + marker.length + 40)
  const relativeIndex = window.indexOf('[')
  if (relativeIndex < 0) throw new Error('LOGO_PNG_BASE64_PARTS has no array')
  const body = sliceBrackets(source, at + relativeIndex, '[', ']')
  const parts = [...body.matchAll(/'([^'\\]*)'/g)].map((match) => match[1])
  if (parts.length === 0) throw new Error('LOGO_PNG_BASE64_PARTS is empty')
  return Buffer.from(parts.join(''), 'base64')
}

function presenceStates(source: string): string[] {
  const states = stringsIn(source, 'presenceStateSchema') ?? stringsIn(source, 'PRESENCE_STATES')
  if (!states || states.length === 0) throw new Error('PresenceState members are missing')
  return states
}

function schemaFields(source: string, names: readonly string[]): string[] {
  for (const name of names) {
    const at = exportAt(source, name)
    if (at < 0) continue
    const window = source.slice(at, at + name.length + 120)
    const relativeIndex = window.indexOf('{')
    if (relativeIndex < 0) continue
    const keys = topLevelKeys(sliceBrackets(source, at + relativeIndex, '{', '}'))
    if (keys.length === 0) throw new Error(`${name} has no fields`)
    return keys
  }
  throw new Error(`missing schema ${names.join(' or ')}`)
}

function topLevelKeys(body: string): string[] {
  const keys: string[] = []
  let depth = 0
  let quote: string | null = null
  let token = ''
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]
    if (quote) {
      if (ch === '\\') {
        i += 1
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch
      token = ''
      continue
    }
    if (ch === '{' || ch === '(' || ch === '[') {
      depth += 1
      token = ''
      continue
    }
    if (ch === '}' || ch === ')' || ch === ']') {
      depth = Math.max(0, depth - 1)
      token = ''
      continue
    }
    if (depth > 0) continue
    if (ch === ':') {
      const name = token.trim()
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) keys.push(name)
      token = ''
      continue
    }
    if (ch === ',' || ch === ';') {
      token = ''
      continue
    }
    token += ch
  }
  return keys
}

function memoText(source: string): string | null {
  const match = source.match(/export const (?:PRESENCE_MEMO_TEXT|TEAMS_NOTICE_TEXT) = '([^']*)'/)
  return match ? match[1] : null
}

function routePaths(source: string): string[] {
  const found: string[] = []
  for (const match of source.matchAll(/\/v1\/presence\/[A-Za-z0-9_-]+|\/api\/messages/g)) {
    if (!found.includes(match[0])) found.push(match[0])
  }
  return found
}

function enumAfter(source: string, name: string): string[] {
  const at = source.indexOf(name)
  if (at < 0) throw new Error(`missing ${name}`)
  const window = source.slice(at, at + name.length + 80)
  const relativeIndex = window.indexOf('[')
  if (relativeIndex < 0) throw new Error(`${name} has no list`)
  const values = [...sliceBrackets(source, at + relativeIndex, '[', ']').matchAll(/'([^'\\]*)'/g)].map(
    (match) => match[1]
  )
  if (values.length === 0) throw new Error(`${name} has no members`)
  return values
}

function manifestConsents(source: string): Consent[] {
  const parsed: unknown = JSON.parse(source)
  if (!parsed || typeof parsed !== 'object') throw new Error('manifest is not an object')
  const authorization = (parsed as { authorization?: unknown }).authorization
  if (!authorization || typeof authorization !== 'object') throw new Error('manifest has no authorization')
  const permissions = (authorization as { permissions?: unknown }).permissions
  if (!permissions || typeof permissions !== 'object') throw new Error('manifest has no permissions')
  const list = (permissions as { resourceSpecific?: unknown }).resourceSpecific
  if (!Array.isArray(list) || list.length === 0) throw new Error('manifest has no resource-specific permissions')
  return list.map((item) => {
    if (!item || typeof item !== 'object') throw new Error('manifest RSC entry is incomplete')
    const name = (item as { name?: unknown }).name
    const type = (item as { type?: unknown }).type
    if (typeof name !== 'string' || typeof type !== 'string' || name === '' || type === '') {
      throw new Error('manifest RSC entry is incomplete')
    }
    return { name, type }
  })
}

function installConsents(source: string): Consent[] {
  const found: Consent[] = []
  for (const match of source.matchAll(/\{[^{}]*\}/g)) {
    const name = match[0].match(/permissionValue:\s*'([^']+)'/)
    const type = match[0].match(/permissionType:\s*'([^']+)'/)
    if (!name && !type) continue
    if (!name || !type) throw new Error('install RSC entry is incomplete')
    found.push({ name: name[1], type: type[1] })
  }
  if (found.length === 0) throw new Error('install call consents to no RSC permission')
  return found
}

function consentKey(list: Consent[]): string[] {
  return list.map((item) => `${item.type}:${item.name}`).sort()
}

function verifiesBeforeRead(source: string, fnName: string): boolean {
  const start = source.indexOf(`async function ${fnName}`)
  if (start < 0) return false
  const next = source.indexOf('\nasync function ', start + fnName.length)
  const body = source.slice(start, next === -1 ? source.length : next)
  const verifyAt = body.indexOf('verifyRs256Jwt')
  const readAt = body.indexOf('readJson')
  return verifyAt >= 0 && readAt > verifyAt
}

function productionSources(): SourceText[] {
  const out: SourceText[] = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
        continue
      }
      if (!/\.tsx?$/.test(entry.name) || /\.test\./.test(entry.name)) continue
      out.push({ file: relative(repoRoot, full), text: readFileSync(full, 'utf8') })
    }
  }
  walk(srcRoot)
  return out
}

function patternHits(files: SourceText[], pattern: RegExp): string[] {
  return files.filter((item) => !item.file.includes('.test.') && pattern.test(item.text)).map((item) => item.file)
}

function readOptional(specifier: string): string | null {
  try {
    return readModuleSource(__dirname, specifier).text
  } catch (error) {
    if (error instanceof Error && error.message.includes('did not resolve')) return null
    throw error
  }
}

function sameSorted(left: readonly string[], right: readonly string[]): void {
  expect([...left].sort()).toEqual([...right].sort())
}

describe('teams presence contract', () => {
  describe('drift', () => {
    it('treats the desktop and service schema shapes as the same request contract', () => {
      expect(presenceStates(DESKTOP_SHAPE)).toEqual(presenceStates(SERVICE_SHAPE))
      expect(schemaFields(DESKTOP_SHAPE, JOIN_SCHEMAS)).toEqual(schemaFields(SERVICE_SHAPE, JOIN_SCHEMAS))
      expect(schemaFields(DESKTOP_SHAPE, LEAVE_SCHEMAS)).toEqual(schemaFields(SERVICE_SHAPE, LEAVE_SCHEMAS))
      expect(schemaFields(SERVICE_SHAPE, JOIN_SCHEMAS)).toEqual([...JOIN_FIELDS])
      expect(schemaFields(SERVICE_SHAPE, LEAVE_SCHEMAS)).toEqual([...LEAVE_FIELDS])
    })

    it('fails when a state, a request field, or the memo drifts', () => {
      const renamed = DESKTOP_SHAPE.replace("'already'", "'present'")
      expect(presenceStates(renamed)).not.toEqual(presenceStates(SERVICE_SHAPE))
      const swapped = SERVICE_SHAPE.replace('requestId: z.string().uuid()', 'traceId: z.string().uuid()')
      expect(schemaFields(swapped, JOIN_SCHEMAS)).not.toEqual(schemaFields(DESKTOP_SHAPE, JOIN_SCHEMAS))
      const memo = SERVICE_SHAPE.replace('Notice sentence.', 'A different sentence.')
      expect(memoText(memo)).not.toBe(memoText(SERVICE_SHAPE))
      expect(memoText('export const OTHER = 1')).toBeNull()
      expect(() => presenceStates('export const note = 1')).toThrow(/PresenceState members are missing/)
      expect(() => schemaFields('export const note = 1', JOIN_SCHEMAS)).toThrow(/missing schema/)
    })

    it('fails when a route is added or a callback reads the body before the JWT check', () => {
      const router = PLAN_ROUTES.map((path) => `const PATH = '${path}'`).join('\n')
      sameSorted(routePaths(router), PLAN_ROUTES)
      const extra = routePaths(`${router}\nconst EXTRA = '/v1/presence/roster'`)
      expect(extra.sort()).not.toEqual([...PLAN_ROUTES].sort())
      expect(extra).toContain('/v1/presence/roster')
      expect(routePaths('')).toEqual([])
      const early =
        "async function handleCallback() {\n  await verifyRs256Jwt(token, profile)\n  await readJson(request)\n}\n"
      const late =
        "async function handleCallback() {\n  await readJson(request)\n  await verifyRs256Jwt(token, profile)\n}\n"
      expect(verifiesBeforeRead(early, 'handleCallback')).toBe(true)
      expect(verifiesBeforeRead(late, 'handleCallback')).toBe(false)
      expect(verifiesBeforeRead(early, 'handleMessages')).toBe(false)
    })

    it('fails when the manifest RSC list drifts from the install consent', () => {
      const manifest = JSON.stringify({
        authorization: {
          permissions: {
            resourceSpecific: [{ name: 'Calls.JoinGroupCalls.Chat', type: 'Application' }]
          }
        }
      })
      const install = "{ permissionValue: 'Calls.JoinGroupCalls.Chat', permissionType: 'Application' }"
      expect(consentKey(manifestConsents(manifest))).toEqual(consentKey(installConsents(install)))
      const wider = manifest.replace('Calls.JoinGroupCalls.Chat', 'Calls.JoinGroupCall.All')
      expect(consentKey(manifestConsents(wider))).not.toEqual(RSC)
      expect(() => manifestConsents('{}')).toThrow(/authorization/)
      expect(() => manifestConsents('{"authorization":{"permissions":{"resourceSpecific":[]}}}')).toThrow(
        /no resource-specific/
      )
      expect(() =>
        manifestConsents('{"authorization":{"permissions":{"resourceSpecific":[{"name":"","type":"Application"}]}}}')
      ).toThrow(/incomplete/)
      expect(() => installConsents('const quiet = 1')).toThrow(/no RSC permission/)
      expect(() => installConsents("{ permissionValue: 'OnlyName' }")).toThrow(/incomplete/)
    })

    it('flags a Graph calling path in production source and ignores a test name', () => {
      const hit = { file: 'main-module', text: 'POST /communications/calls' }
      expect(patternHits([hit], CALLING)).toEqual(['main-module'])
      expect(patternHits([{ file: 'main-module.test.case', text: hit.text }], CALLING)).toEqual([])
      for (const token of [
        '/communications/onlineMeetings',
        'joinMeeting',
        'Calls.JoinGroupCall',
        'Calls.InitiateGroupCall',
        'OnlineMeetings.ReadWrite'
      ]) {
        expect(patternHits([{ file: 'main-module', text: token }], CALLING)).toEqual(['main-module'])
      }
      const callback = patternHits(
        [{ file: 'main-module', text: "fetch('/v1/presence/callback')" }],
        DESKTOP_FORBIDDEN
      )
      expect(callback).toEqual(['main-module'])
    })

    it('fails when one logo byte changes', () => {
      const app = readFileSync(join(repoRoot, 'teams-app', 'logo-48.png'))
      const drifted = Buffer.from(app)
      drifted[drifted.length - 1] ^= 0xff
      expect(app.subarray(0, 8).equals(PNG)).toBe(true)
      expect(drifted.equals(app)).toBe(false)
    })

    it('fails when an embedded logo part drifts', () => {
      const source = "const LOGO_PNG_BASE64_PARTS = [\n  'YWI=',\n]\n"
      const decoded = embeddedLogoPng(source)
      expect(decoded.equals(Buffer.from('ab'))).toBe(true)
      const drifted = source.replace('YWI=', 'YWE=')
      expect(embeddedLogoPng(drifted).equals(decoded)).toBe(false)
      const flipped = Buffer.from(decoded)
      flipped[0] ^= 0xff
      expect(flipped.equals(decoded)).toBe(false)
    })
  })

  describe('live tree', () => {
    const service = readModuleSource(__dirname, '../../teams-presence/src/contract').text
    const router = readModuleSource(__dirname, '../../teams-presence/src/index').text
    const graph = readModuleSource(__dirname, '../../teams-presence/src/graph').text
    const notice = readModuleSource(__dirname, '../shared/teams-chat-notice').text
    const manifest = readFileSync(join(repoRoot, 'teams-app', 'manifest.template.json'), 'utf8')

    it('service states, request fields, refused reasons, and health match the plan', () => {
      expect(presenceStates(service)).toEqual([...PLAN_STATES])
      expect(schemaFields(service, JOIN_SCHEMAS)).toEqual([...JOIN_FIELDS])
      expect(schemaFields(service, LEAVE_SCHEMAS)).toEqual([...LEAVE_FIELDS])
      expect(enumAfter(service, 'refusedReason')).toEqual([...REFUSED])
      expect(service).toContain('export const healthResponseSchema')
      expect(service).toContain('ok: z.literal(true)')
      expect(service).toContain('enabled: z.boolean()')
      const contractRoutes = routePaths(service)
      if (contractRoutes.length > 0) sameSorted(contractRoutes, PLAN_ROUTES)
    })

    it('service memo equals the desktop notice sentence', () => {
      expect(memoText(service)).toBe(TEAMS_NOTICE_TEXT)
      expect(memoText(notice)).toBe(TEAMS_NOTICE_TEXT)
      expect(TEAMS_NOTICE_TEXT).toBe('Métis is recording this call.')
    })

    it('router exposes the plan routes, and callback and messages check the JWT first', () => {
      sameSorted(routePaths(router), PLAN_ROUTES)
      const healthAt = router.indexOf("'/v1/presence/health'")
      const getAt = router.indexOf("request.method !== 'GET'")
      const postAt = router.indexOf("request.method !== 'POST'")
      expect(healthAt).toBeGreaterThanOrEqual(0)
      expect(getAt).toBeGreaterThan(healthAt)
      expect(postAt).toBeGreaterThan(getAt)
      expect(verifiesBeforeRead(router, 'handleCallback')).toBe(true)
      expect(verifiesBeforeRead(router, 'handleMessages')).toBe(true)
    })

    it('a resolved shared desktop contract matches the service request contract', () => {
      const desktop = readOptional('../shared/teams-presence-contract')
      if (desktop === null) {
        expect(presenceStates(service)).toEqual([...PLAN_STATES])
        return
      }
      expect(presenceStates(desktop)).toEqual(presenceStates(service))
      expect(schemaFields(desktop, JOIN_SCHEMAS)).toEqual(schemaFields(service, JOIN_SCHEMAS))
      expect(schemaFields(desktop, LEAVE_SCHEMAS)).toEqual(schemaFields(service, LEAVE_SCHEMAS))
      expect(routePaths(desktop)).toEqual(routePaths(service))
      const memo = memoText(desktop)
      if (memo !== null) expect(memo).toBe(TEAMS_NOTICE_TEXT)
      const reasons = desktop.includes('RefusedReasonSchema') ? enumAfter(desktop, 'RefusedReasonSchema') : null
      if (reasons) expect(reasons).toEqual([...REFUSED])
    })

    it('a resolved desktop caller uses only join and leave', () => {
      const caller = readOptional('./teams-meeting-presence')
      if (caller === null) {
        expect(patternHits(productionSources(), DESKTOP_FORBIDDEN)).toEqual([])
        return
      }
      sameSorted(routePaths(caller), DESKTOP_ROUTES)
      expect(routePaths(caller)).not.toContain('/v1/presence/callback')
      expect(routePaths(caller)).not.toContain('/api/messages')
    })

    it('manifest RSC list equals the permissions the install call consents to', () => {
      expect(consentKey(manifestConsents(manifest))).toEqual(RSC)
      expect(consentKey(installConsents(graph))).toEqual(RSC)
    })

    it('service logo bytes match the teams app logo', () => {
      const app = readFileSync(join(repoRoot, 'teams-app', 'logo-48.png'))
      const serviceLogo = readFileSync(join(repoRoot, 'teams-presence', 'assets', 'logo-48.png'))
      expect(app.subarray(0, 8).equals(PNG)).toBe(true)
      expect(serviceLogo.subarray(0, 8).equals(PNG)).toBe(true)
      expect(serviceLogo.equals(app)).toBe(true)
    })

    it('embedded card logo matches both logo files', () => {
      const logo = readModuleSource(__dirname, '../../teams-presence/src/logo').text
      expect(logo).toContain('data:image/png;base64,${LOGO_PNG_BASE64_PARTS.join')
      const embedded = embeddedLogoPng(logo)
      const app = readFileSync(join(repoRoot, 'teams-app', 'logo-48.png'))
      const serviceLogo = readFileSync(join(repoRoot, 'teams-presence', 'assets', 'logo-48.png'))
      expect(embedded.subarray(0, 8).equals(PNG)).toBe(true)
      expect(embedded.equals(app)).toBe(true)
      expect(embedded.equals(serviceLogo)).toBe(true)
      const flipped = Buffer.from(embedded)
      flipped[flipped.length - 1] ^= 0xff
      expect(flipped.equals(app)).toBe(false)
      expect(flipped.equals(serviceLogo)).toBe(false)
    })

    it('no production file under src names a Graph calling path or the bot endpoints', () => {
      const sources = productionSources()
      expect(patternHits(sources, CALLING)).toEqual([])
      expect(patternHits(sources, DESKTOP_FORBIDDEN)).toEqual([])
    })

    it('npm test chains the teams app suite', () => {
      const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as {
        scripts: Record<string, string>
      }
      const parts = pkg.scripts.test.split('&&').map((part) => part.trim())
      expect(pkg.scripts['test:teams-app']).toBe('vitest run --config teams-app/vitest.config.ts')
      expect(pkg.scripts['//test:teams-app']).toContain('Chained into npm test')
      expect(parts).toContain('npm run test:teams-presence')
      expect(parts).toContain('npm run test:teams-app')
    })

    it('presence roster imports the shared roster name cleaner', () => {
      const roster = readModuleSource(__dirname, '../../teams-presence/src/call-roster').text
      expect(roster).toContain("from '../../src/shared/speaker-attribution/roster-names'")
      expect(roster).toContain('cleanRosterDisplayName')
    })
  })
})
