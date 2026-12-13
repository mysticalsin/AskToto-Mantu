/**
 * cloudflare-provider.contract.test.ts — structural proof that Cloudflare is wired as a first-class
 * provider AND that the "no embedded account token" design survives future edits.
 *
 * The design (product owner, not negotiable here): Métis never ships a Cloudflare account token. A packaged
 * Electron app cannot keep a secret — `npx asar extract` recovers any embedded string. So the account
 * token lives as a Wrangler secret on a Worker the OPERATOR deploys, and each install holds only that
 * Worker's URL (settings.cloudflareBaseUrl) plus a per-user METIS_PROXY_KEY in the encrypted key store.
 *
 * index.ts is ~313 KB of Electron main wired to app/BrowserWindow singletons and cannot be imported in a
 * unit test, so — following index-audit-fixes.contract.test.ts / Settings.contract.test.ts's established
 * "structural proof" pattern (readFileSync + anchored regex over the real source) — these pin the shape of
 * each seam. Anchors are identifiers and comments, never line numbers.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import ts from 'typescript'
import { readModuleSource } from '../test-helpers/module-source'
import { sourceIndexOf } from '../../scripts/lib/source-layout'
import { PROVIDERS } from '@shared/providers'
import { providerEnvironmentVariable } from './secrets'
import {
  COOLDOWN_MS,
  isCoolingDown,
  recordAuthFailure,
  recordRateLimited,
  recordSuccess,
  resetAllProviderHealth
} from './llm/provider-health'

// Only the pure provider-name lookup is executed; no profile or encryption backend is opened here.
vi.mock('electron', () => ({ app: {}, safeStorage: {} }))

// Normalize CRLF to LF so every anchor is line-ending independent on a Windows checkout.
const read = (...p: string[]): string => readFileSync(join(__dirname, ...p), 'utf8').replace(/\r\n/g, '\n')

const indexSource = read('index.ts')
const ingestSource = read('brain', 'ingest.ts')
const storeSource = read('store.ts')
const secretsSource = read('secrets.ts')
// G20: the marker/keystore decrypt branches moved out of store.ts into one shared opener.
const sealedSource = readModuleSource(__dirname, './sealed-credential').text
const openaiSource = read('llm', 'openai.ts')
const settingsSource = read('..', 'renderer', 'src', 'features', 'settings', 'AiSection.tsx')
const apiKeyOneSource = read('..', 'renderer', 'src', 'features', 'settings', 'ApiKeyOne.tsx')
const indexHtml = read('..', 'renderer', 'index.html')

/** Follow the moved map through the actual reader and both encrypted writer branches. */
const compactText = (text: string): string => text.replace(/\s/g, '')

function encryptedProxyKeyRoute(store: string, secrets: string): boolean {
  // This parser label is synthetic; keep real source-read paths literal above.
  const fixtureExtension = '.' + 'ts'
  const parse = (text: string) => ts.createSourceFile('keys' + fixtureExtension, text, ts.ScriptTarget.Latest, true)
  const nodes = (root: ts.Node): ts.Node[] => {
    const found: ts.Node[] = []
    const visit = (node: ts.Node): void => {
      found.push(node)
      ts.forEachChild(node, visit)
    }
    visit(root)
    return found
  }
  const compact = (node: ts.Node) => node.getText().replace(/\s/g, '')
  const source = parse(store)
  const secretSource = parse(secrets)
  const imported = (name: string, module: string) =>
    source.statements.some(
      (node) =>
        ts.isImportDeclaration(node) &&
        ts.isStringLiteral(node.moduleSpecifier) &&
        node.moduleSpecifier.text === module &&
        !node.importClause?.isTypeOnly &&
        node.importClause?.namedBindings &&
        ts.isNamedImports(node.importClause.namedBindings) &&
        node.importClause.namedBindings.elements.some(
          (item) => item.name.text === name && !item.propertyName && !item.isTypeOnly
        )
    )
  const functionBody = (file: ts.SourceFile, name: string) =>
    file.statements.find(
      (node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === name
    )?.body
  const getter = functionBody(source, 'getApiKey')
  const setter = functionBody(source, 'setApiKey')
  const lookup = functionBody(secretSource, 'providerEnvironmentVariable')
  if (
    !getter ||
    !setter ||
    !lookup ||
    !imported('providerEnvironmentVariable', './secrets') ||
    !imported('encryptSecret', './secrets') ||
    !imported('safeStorage', 'electron')
  )
    return false
  const secretNodes = nodes(secretSource)
  const map = secretNodes.find(
    (node): node is ts.VariableDeclaration =>
      ts.isVariableDeclaration(node) && node.name.getText() === 'PROVIDER_ENV_VARIABLE'
  )
  if (
    !map?.initializer ||
    !ts.isObjectLiteralExpression(map.initializer) ||
    !map.initializer.properties.some(
      (node) =>
        ts.isPropertyAssignment(node) &&
        node.name.getText() === 'cloudflare' &&
        ts.isStringLiteral(node.initializer) &&
        node.initializer.text === 'METIS_PROXY_KEY'
    ) ||
    !lookup.statements.some(
      (node) => ts.isReturnStatement(node) && node.expression?.getText() === 'PROVIDER_ENV_VARIABLE[provider]'
    )
  )
    return false
  const reader = nodes(getter)
  if (reader.some((node) => ts.isVariableDeclaration(node) && node.name.getText() === 'providerEnvironmentVariable'))
    return false
  const env = reader.find(
    (node) =>
      ts.isVariableDeclaration(node) && compact(node) === 'env=process.env[providerEnvironmentVariable(provider)]'
  )
  const liveEnv = getter.statements.find((node) => ts.isIfStatement(node) && compact(node) === 'if(env)returnenv')
  const cached = reader.find((node) => ts.isCallExpression(node) && compact(node) === '_apiKeyCache.has(provider)')
  const readerHas = (text: string) => reader.some((node) => ts.isCallExpression(node) && compact(node) === text)
  if (
    !env ||
    !liveEnv ||
    !cached ||
    env.pos >= liveEnv.pos ||
    liveEnv.pos >= cached.pos ||
    !readerHas('readFileSync(keyPath(provider))') ||
    !readerHas("openSealedCredential(buf,{marker:AES_KEY_MARKER,credential:'provider-api-key',scope:provider})") ||
    !compactText(sealedSource).includes('decryptSecret(buf.subarray(marker.length))') ||
    !compactText(sealedSource).includes('safeStorage.decryptString(buf)')
  )
    return false
  const path = source.statements
    .flatMap((node) => (ts.isVariableStatement(node) ? [...node.declarationList.declarations] : []))
    .find((node) => node.name.getText() === 'keyPath')
  if (!path?.initializer || compact(path.initializer) !== '(provider:ProviderId)=>join(dir(),`key-${provider}.bin`)')
    return false
  const writer = nodes(setter)
  const branch = setter.statements.find(
    (node): node is ts.IfStatement =>
      ts.isIfStatement(node) &&
      (compact(node.expression) === 'useFileBackend()' || compact(node.expression) === 'usesMasterKeyBackend()')
  )
  if (!branch || !ts.isBlock(branch.thenStatement) || !branch.elseStatement || !ts.isBlock(branch.elseStatement))
    return false
  const assignments = writer.filter(
    (node): node is ts.BinaryExpression =>
      ts.isBinaryExpression(node) &&
      compact(node.left) === 'blob' &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken
  )
  const atomicWriter = functionBody(source, 'writeSealedBlobAtomic')
  const atomicNodes = atomicWriter ? nodes(atomicWriter) : []
  const writes = (atomicWriter ?? setter).statements.find((node): node is ts.TryStatement => ts.isTryStatement(node))
    ?.tryBlock.statements
  const writesViaAtomic =
    !!atomicWriter &&
    writer.some((node) => ts.isCallExpression(node) && compact(node).startsWith('writeSealedBlobAtomic(p,blob,')) &&
    atomicNodes.some((node) => ts.isVariableDeclaration(node) && compact(node) === 'tmp=`${p}.tmp`')
  const writesInline = writer.some((node) => ts.isVariableDeclaration(node) && compact(node) === 'tmp=`${p}.tmp`')
  return (
    writer.some((node) => ts.isVariableDeclaration(node) && compact(node) === 'p=keyPath(provider)') &&
    writer.some((node) => ts.isVariableDeclaration(node) && compact(node) === 'trimmed=key.trim()') &&
    (writesViaAtomic || writesInline) &&
    assignments.length === 2 &&
    nodes(branch.thenStatement).some(
      (node) =>
        ts.isBinaryExpression(node) && compact(node) === 'blob=Buffer.concat([AES_KEY_MARKER,encryptSecret(trimmed)])'
    ) &&
    nodes(branch.elseStatement).some(
      (node) => ts.isBinaryExpression(node) && compact(node) === 'blob=safeStorage.encryptString(trimmed)'
    ) &&
    nodes(branch.elseStatement).some(
      (node) =>
        ts.isIfStatement(node) &&
        compact(node.expression) === '!safeStorage.isEncryptionAvailable()' &&
        nodes(node.thenStatement).some(ts.isThrowStatement)
    ) &&
    [branch.thenStatement, branch.elseStatement].every((block) =>
      nodes(block).some((node) => ts.isCallExpression(node) && compact(node) === 'prepareFileKeyForWrite()')
    ) &&
    !!writes &&
    writes.length >= 2 &&
    compact(writes[0]) === 'writeFileSync(tmp,blob,{mode:0o600})' &&
    compact(writes[1]) === 'renameSync(tmp,p)'
  )
}

describe('no Cloudflare account token can reach a build', () => {
  const shipped = [indexSource, ingestSource, storeSource, secretsSource, openaiSource, settingsSource]

  it('embeds no Cloudflare account id and no bearer credential in any source that ships', () => {
    for (const source of shipped) {
      // Métis talks to the operator Worker, never to the account-scoped REST endpoint directly, and a
      // Cloudflare account id is 32 lowercase hex chars. Neither belongs in a literal here.
      expect(source).not.toMatch(/api\.cloudflare\.com/)
      expect(source).not.toMatch(/CLOUDFLARE_API_TOKEN\s*[:=]\s*['"][^'"]/)
      expect(source).not.toMatch(/['"][0-9a-f]{32}['"]/)
    }
  })

  it('ships no default endpoint, so there is nowhere for a shared credential to point', () => {
    expect(PROVIDERS.cloudflare.baseUrl).toBe('')
    // The Worker URL only ever comes from settings; no literal workers.dev host in main-process code.
    expect(indexSource).not.toMatch(/workers\.dev/)
    expect(ingestSource).not.toMatch(/workers\.dev/)
    expect(storeSource).not.toMatch(/workers\.dev/)
  })

  it('routes the per-user proxy key through the encrypted key store, not settings.json', () => {
    expect(providerEnvironmentVariable('cloudflare')).toBe('METIS_PROXY_KEY')
    expect(encryptedProxyKeyRoute(storeSource, secretsSource)).toBe(true)
    // The key must never be declared as a settings field alongside the URL.
    expect(read('..', 'shared', 'ipc.ts')).not.toMatch(/cloudflareApiKey|cloudflareToken|metisProxyKey/i)
  })

  it('rejects a disconnected secret lookup or plaintext provider-key write', () => {
    const mutations = [
      ['store', '  providerEnvironmentVariable,', '  type providerEnvironmentVariable,'],
      ['store', "} from './secrets'", "} from './unused-secrets'"],
      ['store', 'process.env[providerEnvironmentVariable(provider)]', "process.env['CLOUDFLARE_API_TOKEN']"],
      ['store', 'blob = Buffer.concat([AES_KEY_MARKER, encryptSecret(trimmed)])', 'blob = Buffer.from(trimmed)'],
      ['store', 'blob = safeStorage.encryptString(trimmed)', 'blob = Buffer.from(trimmed)'],
      ['store', 'writeFileSync(tmp, blob, { mode: 0o600 })', 'writeFileSync(tmp, trimmed, { mode: 0o600 })'],
      [
        'store',
        'writeFileSync(tmp, blob, { mode: 0o600 })\n    renameSync(tmp, p)',
        'writeFileSync(tmp, blob, { mode: 0o600 })\n    renameSync(tmp, settingsPath())'
      ],
      [
        'store',
        'prepareFileKeyForWrite()\n    if (!safeStorage.isEncryptionAvailable())',
        'prepareFileKeyForWrite()\n    if (false)'
      ],
      ['secrets', "cloudflare: 'METIS_PROXY_KEY'", "cloudflare: 'CLOUDFLARE_API_TOKEN'"],
      ['secrets', 'return PROVIDER_ENV_VARIABLE[provider]', "return 'CLOUDFLARE_API_TOKEN'"]
    ] as const
    for (const [file, before, after] of mutations) {
      const source = file === 'store' ? storeSource : secretsSource
      expect(source, before).toContain(before)
      const changed = source.replace(before, after)
      expect(changed, before).not.toBe(source)
      expect(
        encryptedProxyKeyRoute(file === 'store' ? changed : storeSource, file === 'secrets' ? changed : secretsSource),
        before
      ).toBe(false)
    }
  })
})

describe('every request seam resolves the endpoint through providerBaseUrl', () => {
  it('the live ask path no longer hand-rolls the custom/dust ternary', () => {
    expect(indexSource).toMatch(/const baseURL = providerBaseUrl\(provider, s\)/)
    expect(indexSource).not.toMatch(/provider === 'custom' \? s\.customBaseUrl/)
  })

  it('the import-recap path resolves the same way', () => {
    expect(indexSource).toMatch(/baseURL: local \? undefined : providerBaseUrl\(provider, settings\)/)
  })

  it('brain ingest sends BYOK to its endpoint and managed requests only through Operator', () => {
    const start = ingestSource.indexOf('function runCompletionOnce(')
    const end = ingestSource.indexOf('workspaceId:', start)
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    const request = ingestSource.slice(start, end)
    expect(request).toMatch(/baseURL: picked\.operatorTransport \? undefined : providerBaseUrl\(provider, s\)/)
    expect(request).toMatch(/apiKey: picked\.operatorTransport \? '' : key/)
    expect(request).toMatch(/viaOperator: !!picked\.operatorTransport/)
    expect(request).toMatch(/operatorTransport: picked\.operatorTransport/)
    expect(ingestSource).not.toMatch(/provider === 'custom' \? s\.customBaseUrl/)
  })

  it('the Settings key tester resolves the same way, so Test hits what the ask flow will', () => {
    expect(storeSource).toMatch(/const baseURL = providerBaseUrl\(provider, settings\)/)
    expect(storeSource).toMatch(/requiresUserBaseUrl\(provider\) && !baseURL/)
  })
})

describe('an unconfigured endpoint is a routing decision, never a silent redirect to OpenAI', () => {
  it('publicSettings marks Cloudflare unready until an https Worker URL exists', () => {
    expect(indexSource).toMatch(/s\.provider === 'cloudflare'/)
    expect(indexSource).toMatch(/test\(s\.cloudflareBaseUrl\)/)
  })

  // Inspect each request seam separately: another correct copy elsewhere must not hide a removed gate.
  const sliceFrom = (marker: string, end: string): string => {
    const start = sourceIndexOf(indexSource, marker)
    expect(start, `anchor "${marker}" no longer exists in index.ts`).toBeGreaterThan(-1)
    const stop = sourceIndexOf(indexSource, end, start)
    expect(stop, `end anchor "${end}" no longer follows "${marker}"`).toBeGreaterThan(start)
    return indexSource.slice(start, stop)
  }
  it('pickFailover refuses a bring-your-own-endpoint provider that has none', () => {
    // Cloudflare ships a default model, so the key + model checks alone would let the failover walk hand
    // it to streamOpenAI with no baseURL — where the SDK default base URL is OpenAI's own backend.
    const eligible = sliceFrom('const eligible = ', 'const budgetBlocked')
    // A funded provider may bypass its BYOK endpoint only while there is NO user key. A user key must
    // never be sent to an SDK default endpoint merely because that provider is also funded.
    expect(eligible).toMatch(
      /\(\(!getApiKey\(p\) && operatorFundedProviders\(\)\.includes\(p\)\) \|\|\s*!requiresUserBaseUrl\(p\) \|\|\s*!!providerBaseUrl\(p, s\)\)/
    )
    expect(eligible).toMatch(/!allowed \|\| allowed\.includes\(p\)/)
  })

  it('MQA-214: visionAvailable refuses a provider with no endpoint, and no provider is vision-capable', () => {
    // Without this gate a stored METIS_PROXY_KEY and no Worker URL — the ordinary state between the
    // operator sending the key and sending the URL — lights up the screen-ask affordances and prewarms
    // REAL captures (App.tsx canPrewarm → Bar.tsx onFocus → prewarmCapture) for an unsendable request.
    expect(sliceFrom('visionAvailable:', '|| localVisionReady')).toMatch(/screenAnswerReady\(p\)/)
    const ready = sliceFrom('const screenAnswerReady =', 'const providerReady =')
    expect(ready).toMatch(/!requiresUserBaseUrl\(p\) \|\| !!providerBaseUrl\(p, s\)/)
    expect(ready).toMatch(/hasApiKey\(p\) \|\| funded\.includes\(p\)/)
    expect(ready).not.toMatch(/operatorVisionModel|PROVIDERS\[p\]\.vision/)
    expect(indexSource).not.toMatch(/OPERATOR_VISION_MODEL|operatorVisionModel/)
    expect(
      Object.values(PROVIDERS)
        .filter((def) => def.vision)
        .map((def) => def.id)
    ).toEqual([])
    expect(indexSource).not.toMatch(/providerVisionOk/)
    expect(indexSource).toMatch(/settleScreenAsk\(req\)/)
    expect(sliceFrom('function publicSettings()', 'const screenAnswerReady =')).toMatch(
      /const funded = operatorFundedProviders\(\)/
    )
  })

  it('the ask eligibility chain names the missing endpoint instead of failing mid-stream', () => {
    expect(indexSource).toMatch(/requiresUserBaseUrl\(provider\) && !baseURL/)
    expect(indexSource).toMatch(/No endpoint URL set for \$\{def\.label\}/)
  })

  it('the brain ingest candidate walk applies the same rule, so no transcript is misrouted', () => {
    expect(ingestSource).toMatch(/const transport = operatorAskTransport\(s\)/)
    expect(ingestSource).toMatch(
      /const operatorTransport = !key && def\.kind !== 'cli' && funded\.includes\(p\) \? transport : null/
    )
    expect(ingestSource).toMatch(
      /if \(!operatorTransport && requiresUserBaseUrl\(p\) && !providerBaseUrl\(p, s\)\) continue/
    )
  })

  it('streamOpenAI still refuses as the last line of defence', () => {
    expect(openaiSource).toMatch(/if \(requiresUserBaseUrl\(opts\.providerId\) && !opts\.baseURL\)/)
  })
})

describe('Settings offers Cloudflare connect, not a paste happy path', () => {
  it('opens Operator /cloudflare/connect from the provider tile and a Log in button', () => {
    expect(settingsSource).toMatch(/connectCloudflare/)
    // 5bc3c5093f moved window.toto.cloudflareConnect into useCloudflareConnect.
    expect(settingsSource).toMatch(/useCloudflareConnect/)
    expect(settingsSource).toMatch(/data-cf-aig-connect/)
    expect(settingsSource).toMatch(/Log in to Cloudflare/)
    expect(settingsSource).toMatch(/id === 'cloudflare' \? connectCloudflare/)
    expect(indexSource).toMatch(/cloudflareConnectTarget\(getSettings\(\)\)/)
    expect(indexSource).toMatch(/shell\.openExternal\(target\.href\)/)
  })

  it('auto-opens Advanced for every provider that needs a URL, not just Custom by name', () => {
    expect(apiKeyOneSource).toMatch(/useState\(requiresUserBaseUrl\(provider\)\)/)
    expect(apiKeyOneSource).toMatch(/if \(requiresUserBaseUrl\(provider\)\) setAdvOpen\(true\)/)
  })

  it('does not offer Worker URL + METIS_PROXY_KEY paste as the happy path', () => {
    expect(settingsSource).not.toMatch(/value=\{settings\.cloudflareBaseUrl\}/)
    expect(settingsSource).not.toMatch(/Paste the Worker/)
    // The connect button is the one primary action; the card says there is nothing to paste.
    expect(settingsSource).toMatch(/Nothing to paste/)
  })
})

describe('renderer CSP is deliberately untouched', () => {
  it('does not grant blanket https: to accommodate a per-install Worker URL', () => {
    // Asks stream from the MAIN process, which no page CSP governs — Grok and Gemini already ship with no
    // connect-src entry and work. A wildcard here would weaken the renderer for every other provider to
    // serve a provider that never uses it.
    // Anchor on the real policy attribute, not the first 'connect-src' in the file — the explanatory
    // comment above it legitimately quotes the directive it is explaining.
    const policy = indexHtml.slice(indexHtml.indexOf('content="default-src'))
    const csp = policy.slice(policy.indexOf('connect-src'), policy.indexOf('script-src'))
    expect(csp).not.toMatch(/https:\s/)
    expect(csp).not.toMatch(/workers\.dev/)
    // ...and the reasoning is written down where the next person will look for it.
    expect(indexHtml).toMatch(/cloudflareBaseUrl/)
  })
})

/**
 * MQA-003/MQA-004: the circuit breaker is keyed by ProviderId and nothing in it enumerates providers, so
 * a registry addition joins automatically. Proving that with the real module beats asserting it in prose —
 * if someone ever adds a per-provider carve-out, this is what catches it.
 */
describe('Cloudflare participates in the circuit breaker like any sibling', () => {
  beforeEach(() => resetAllProviderHealth())
  afterEach(() => resetAllProviderHealth())

  it('needs two auth strikes before cooling down, exactly like a keyed cloud provider', () => {
    const now = Date.UTC(2026, 7, 20, 12, 0, 0)
    expect(recordAuthFailure('cloudflare', '401 Invalid proxy key', now)).toBe(false)
    expect(isCoolingDown('cloudflare', now)).toBe(false)
    expect(recordAuthFailure('cloudflare', '401 Invalid proxy key', now)).toBe(true)
    expect(isCoolingDown('cloudflare', now)).toBe(true)
    // ...and recovers on its own once the window elapses, so a rotated METIS_PROXY_KEY works without a restart.
    expect(isCoolingDown('cloudflare', now + COOLDOWN_MS + 1)).toBe(false)
  })

  it('cools immediately on a rate limit and clears on the next success', () => {
    const now = Date.UTC(2026, 7, 20, 12, 0, 0)
    // The operator's AI Gateway can rate-limit the whole team, so this is a live path, not a hypothetical.
    recordRateLimited('cloudflare', null, now)
    expect(isCoolingDown('cloudflare', now)).toBe(true)
    recordSuccess('cloudflare')
    expect(isCoolingDown('cloudflare', now)).toBe(false)
  })

  it('is reachable by the failover walk, which enumerates the registry rather than a hand-kept list', () => {
    expect(Object.keys(PROVIDERS)).toContain('cloudflare')
    // MQA-269 moved the enumeration one line up (`const all = Object.keys(PROVIDERS)…`), with the order
    // derived from it — the walk still enumerates the registry, which is the invariant this pins.
    expect(indexSource).toMatch(/const all = Object\.keys\(PROVIDERS\) as ProviderId\[\]/)
    expect(indexSource).toMatch(/const order = userOrder\.length/)
  })
})

describe('MQA-213 — a gateway failure only its operator can clear is never rewritten as the user network', () => {
  it('checks the operator-fault marker BEFORE the transient rewrite, because a 502 matches both', () => {
    // The order is the fix. isTransient matches the same 502, so if these two branches were ever swapped
    // every user in an org would be told to check their wifi while the real cause is a secret on the
    // Worker — which is exactly what shipped before this branch existed.
    expect(indexSource).toMatch(/isProxyOperatorFault\(message\)\s*\n?\s*\? stripProxyFaultMarker\(message\)/)
    const fault = indexSource.indexOf('isProxyOperatorFault(message)')
    const network = indexSource.indexOf('Check your network and try again.')
    expect(fault).toBeGreaterThan(-1)
    expect(network).toBeGreaterThan(fault)
  })

  it('strips the routing marker on the Settings Test surface too, where the same message is shown raw', () => {
    expect(storeSource).toMatch(/stripProxyFaultMarker\(e instanceof Error \? e\.message : String\(e\)\)/)
  })
})

describe('MQA-217 — the optional AI Gateway pin can be uncommented without breaking the deploy', () => {
  // wrangler.jsonc is the one file in this feature an OPERATOR edits by hand, following an instruction
  // written in three places (the file itself, cloudflare-proxy/README.md, docs/CLOUDFLARE.md). It used
  // to keep the commented `vars` line AFTER the last real member with no comma anywhere, so following
  // that instruction produced two members with nothing between them and `wrangler deploy` died on the
  // config parse — at the exact moment an operator is reacting to abuse by installing a rate limit.
  const jsonc = read('..', '..', 'cloudflare-proxy', 'wrangler.jsonc')
  const VARS_LINE = /^(\s*)\/\/ ("vars": \{ "CF_AI_GATEWAY_ID": "<YOUR_GATEWAY_ID>" \},)$/m

  /** Strict-JSON parse of a JSONC file: drop whole-line comments, keep everything else. */
  const parse = (text: string): Record<string, unknown> =>
    JSON.parse(text.replace(/^\s*\/\/.*$/gm, '')) as Record<string, unknown>

  it('parses as committed', () => {
    expect(parse(jsonc).name).toBe('metis-cloudflare-proxy')
  })

  it('still parses with the documented line uncommented, and the var lands where the Worker reads it', () => {
    expect(jsonc, 'the commented vars line moved or was reworded').toMatch(VARS_LINE)
    const uncommented = jsonc.replace(VARS_LINE, '$1$2')
    const config = parse(uncommented) as { vars?: Record<string, string> }
    expect(config.vars?.CF_AI_GATEWAY_ID).toBe('<YOUR_GATEWAY_ID>')
    // Env.CF_AI_GATEWAY_ID is what turns into the cf-aig-gateway-id header on every upstream call.
    expect(read('..', '..', 'cloudflare-proxy', 'src', 'index.ts')).toMatch(/CF_AI_GATEWAY_ID/)
  })
})
