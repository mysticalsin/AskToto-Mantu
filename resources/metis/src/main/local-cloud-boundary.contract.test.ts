// Ledger refs: MQA-147
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { applyAmbientScreenContext } from './features/context-grants'
import { readModuleSource } from '../test-helpers/module-source'

const source = readFileSync(join(__dirname, 'index.ts'), 'utf8').replace(/\r\n/g, '\n')
const ambientSource = readModuleSource(join(__dirname, 'features', 'context-grants'), './ambient-screen').text.replace(
  /\r\n/g,
  '\n'
)

describe('local processing privacy boundary', () => {
  it('drops screen pixels before routing and does not force a screenshot onto local', () => {
    const grounded = source.indexOf('settleScreenAsk(req)')
    const routed = source.indexOf('pickPrimaryProvider(')
    expect(grounded).toBeGreaterThan(-1)
    expect(routed).toBeGreaterThan(grounded)
    expect(source).not.toMatch(/localVisionPrivacyRequired/)
    expect(source).not.toMatch(/localVisionRequired/)
  })

  it('does not tell a person to switch to a vision model when the screen is blank', () => {
    expect(source).toMatch(/settleScreenAsk\(req\) === 'empty'/)
    expect(source).toMatch(/askTurns\.fail\(req\.id, NO_SCREEN_TEXT_MESSAGE\)/)
    expect(source).not.toMatch(/Nothing was sent to a cloud provider/)
    expect(source).not.toMatch(/can't read screenshots/)
  })

  it('never sends a failed local request to a cloud failover provider', () => {
    const start = source.indexOf('const failAttempt = (message: string): void => {')
    expect(start).toBeGreaterThan(-1)
    // Window widened again: the OmniRoute exhaustion-classification block (rate-limit / quota / usage-cap)
    // and the retry-window handling were inserted ahead of the failover line, pushing it further down. The
    // invariant is unchanged — local never fails over to cloud. `preferFree` is the free-first backup flag.
    const body = source.slice(start, start + 7_400)
    expect(body).toMatch(/provider !== 'local' && failover\(attempted\.concat\(provider\), preferFree\)/)
  })

  it('does not start a second provider beside the primary', () => {
    expect(source).not.toContain('hedgeEligible')
    expect(source).not.toContain('HEDGE_DELAY')
    expect(source).toMatch(/attempt\(skipDeadPrimary \?\? primary, skipDeadPrimary \? \[primary\] : \[\]\)/)
  })

  it('redacts the screen description before it crosses to a cloud provider (redactSensitive)', () => {
    // On macOS the pre-analyzed screen context can be a VERBATIM OCR extract (open password manager,
    // terminal with an API key). The injection into req.screenContext, which flows to whatever answer
    // provider is active, cloud included, must be built from the redacted local, never the raw field.
    // The injector moved out of index.ts into the ambient-screen module (G46); index.ts passes the setting.
    const body = ambientSource.slice(ambientSource.indexOf('export function applyAmbientScreenContext'))
    expect(body).toMatch(/const description = deps\.redact \? redactSecrets\(ctx\.description\) : ctx\.description/)
    const assignIdx = body.indexOf('req.screenContext =')
    expect(assignIdx).toBeGreaterThan(-1)
    expect(body.slice(assignIdx)).not.toMatch(/ctx\.description/)
    expect(source).toMatch(/redact: s\.redactSensitive,\s*\n\s*log:/)
  })

  it('redacts the description with the setting before it reaches screenContext (behaviour)', () => {
    const raw = 'Terminal: export KEY=sk-abcdefghijklmnopqrstuvwxyz0123456789'
    const run = (redact: boolean): string | undefined => {
      const req = { mode: 'answer', wantsScreenContext: true, screenContext: undefined as string | undefined }
      applyAmbientScreenContext(req, { fresh: () => ({ description: raw }), redact, log: () => undefined })
      return req.screenContext
    }
    expect(run(true)).not.toContain('sk-abcdefghijklmnopqrstuvwxyz0123456789')
    expect(run(true)).toContain('Terminal')
    expect(run(false)).toBe(raw)
  })

  // MQA-009 (docs/qa/BUG-LEDGER.md): the screen-context injector used to sit INSIDE the
  // `kind !== 'factcheck'` gate that exists to keep brainContext away from fact-check, so
  // "fact-check what's on my screen" reached the model with no screen data at all. The two
  // injections are now siblings: brainContext stays fact-check-excluded, screenContext does not.
  it('injects screen context for fact-check too — only brainContext is fact-check-excluded (MQA-009)', () => {
    const callIdx = source.indexOf('applyAmbientScreenContext(req, {')
    const brainGateIdx = source.indexOf("req.mode === 'answer' && req.kind !== 'factcheck'")
    expect(callIdx).toBeGreaterThan(-1)
    expect(brainGateIdx).toBeGreaterThan(-1)
    // Its guard (now in the module) carries no factcheck exclusion of its own.
    expect(ambientSource).not.toMatch(/factcheck/)
    const req = {
      mode: 'answer',
      kind: 'factcheck',
      wantsScreenContext: true,
      screenContext: undefined as string | undefined
    }
    applyAmbientScreenContext(req, { fresh: () => ({ description: 'A slide.' }), redact: false, log: () => undefined })
    expect(req.screenContext).toBe('A slide.')
  })
})
