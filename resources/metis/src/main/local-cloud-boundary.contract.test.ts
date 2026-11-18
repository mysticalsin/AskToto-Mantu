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
  // MQA-147: the F3 hedge leg is a FRESH dispatch, not a failover out of the primary leg. A request whose primary
  // is the retired 'local' id must never start a keyed cloud provider carrying the unmodified req, base64 image
  // included. `primary !== 'local'` is the one conjunct that closes it.
  it('MQA-147 — never hedge-races a local primary against a cloud provider', () => {
    const start = source.indexOf('const hedgeEligible =')
    expect(start).toBeGreaterThan(-1)
    const end = source.indexOf('if (hedgeEligible) {', start)
    expect(end).toBeGreaterThan(start)
    const gate = source.slice(start, end)
    expect(gate).toMatch(/primary !== 'local'/)
  })

  // The hedge delay stops a merely-slow paid primary being billed twice. Suggest uses a shorter delay
  // (HEDGE_DELAY_SUGGEST_MS) so live turns still fit the budget. No provider name appears in the condition.
  it('sizes the hedge delay by mode for ANY api primary, not just one provider', () => {
    const at = source.indexOf('const hedgeDelayMs')
    expect(at).toBeGreaterThan(-1)
    const decl = source.slice(at, at + 280)
    expect(decl).not.toMatch(/pickFailover/)
    expect(decl).toMatch(/HEDGE_DELAY_SUGGEST_MS/)
    expect(decl).toMatch(/HEDGE_DELAY_MS/)
    expect(decl).not.toMatch(/cloudflare|anthropic|openai/)
    const timerAt = source.indexOf('startHedgeLeg()', at)
    expect(timerAt).toBeGreaterThan(at)
    expect(source.slice(timerAt, timerAt + 120)).toMatch(/\}, hedgeDelayMs\)/)
  })

  it('MQA-147 — a local primary therefore dispatches with no race, so its own guards still apply', () => {
    // The else branch of the hedge dispatch passes no AttemptRace, which is what makes index.ts's
    // `if (!race || race.gate.markDead(race.leg) === 'surface')` terminals actually surface for local.
    expect(source).toMatch(
      /\} else \{\s*[\s\S]{0,120}attempt\(skipDeadPrimary \?\? primary, skipDeadPrimary \? \[primary\] : \[\]\)/
    )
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
