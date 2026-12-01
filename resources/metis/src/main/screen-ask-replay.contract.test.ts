import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { StreamMetaSchema } from '@shared/ipc'
import { readModuleSource } from '../test-helpers/module-source'
import { applyAmbientScreenContext } from './features/context-grants'

/**
 * Source contract for the screen-ask REPLAY path — Retry / "Go deeper" on an answer that saw the screen.
 *
 * Both defects live in the IPC.askStart handler, a single large closure with no injectable seam (there is
 * no index.test.ts — same rationale as ask-degradation-fixes.contract.test.ts and
 * pinned-agent-boundary.contract.test.ts beside it), so the wiring is pinned against the real source. The
 * renderer half of each fix is exercised behaviourally in ../renderer/src/state.useAsk.test.ts.
 *
 *  MQA-182 — the renderer keeps the last vision request verbatim (state.ts lastReqRef) so Retry can replay
 *            the screenshot. Nothing on that path re-checked Private View, so a frame captured before the
 *            switch went on was re-sent to the cloud after it. A stored frame is still the screen.
 *  MQA-180 — the screen fast path sends an INTENT flag only (wantsScreenContext); main re-derives the
 *            description from its own cache. On a replay that cache is usually empty, so the ask reached
 *            the provider with zero screen data while the UI still showed "Viewed screen".
 */
// Normalized to LF like its siblings below: .gitattributes does not pin eol for src/**/*.ts, so a
// Windows checkout with core.autocrlf yields CRLF and every marker containing a literal \n stops
// matching. The assertion is about the shipped expression, never about how git wrote the line ends.
const indexSrc = readFileSync(join(__dirname, 'index.ts'), 'utf8').replace(/\r\n/g, '\n')
const ambientSrc = readModuleSource(join(__dirname, 'features', 'context-grants'), './ambient-screen').text.replace(
  /\r\n/g,
  '\n'
)
const stateSrc = readFileSync(join(__dirname, '..', 'renderer', 'src', 'state.ts'), 'utf8').replace(/\r\n/g, '\n')
const askContextSrc = readModuleSource(join(__dirname, '..', 'renderer', 'src'), './lib/ask-context').text.replace(
  /\r\n/g,
  '\n'
)
const askSrc = readModuleSource(
  join(__dirname, '..', 'renderer', 'src'),
  './features/answer/useAskController'
).text.replace(/\r\n/g, '\n')

const askStartStart = indexSrc.indexOf('ipcMain.handle(IPC.askStart')
const askStartBody = indexSrc.slice(
  askStartStart,
  indexSrc.indexOf('const allowed = getAllowedProviders()', askStartStart)
)

describe('MQA-182 — Private View blocks a REPLAYED screenshot at the ask boundary', () => {
  it('askStart refuses any request carrying a screenshot while Private View is on', () => {
    expect(askStartStart).toBeGreaterThan(-1)
    // Keyed on the payload (req.image), not on mode: the schema permits an image on a non-vision mode,
    // so gating on `mode === 'vision'` would be narrower than the invariant.
    expect(askStartBody).toMatch(/if \(req\.image && privateViewOn\(\)\)/)
  })

  it('audits the refusal like every other capture block, and tells the user why', () => {
    const guard = askStartBody.slice(askStartBody.indexOf('if (req.image && privateViewOn())'))
    expect(guard.slice(0, 700)).toMatch(/auditLog\('capture\.blocked', \{ reason: 'private_view', at: 'ask' \}\)/)
    expect(guard.slice(0, 700)).toMatch(/IPC\.streamError/)
    expect(guard.slice(0, 700)).toMatch(/PRIVATE_VIEW_BLOCKED_MESSAGE/)
    // It must STOP: falling through would ship the frame to the provider anyway.
    expect(guard.slice(0, 700)).toMatch(/\n\s+return\n/)
  })

  it('the refusal copy is the one getScreenshot already throws — one wording for one promise', () => {
    expect(indexSrc).toMatch(/const PRIVATE_VIEW_BLOCKED_MESSAGE =/)
    expect(indexSrc).toMatch(/super\(PRIVATE_VIEW_BLOCKED_MESSAGE\)/)
    // The renderer's Private-View copy path keys off this phrasing (App.tsx /private view/i).
    const decl = indexSrc.slice(indexSrc.indexOf('const PRIVATE_VIEW_BLOCKED_MESSAGE ='))
    expect(decl.slice(0, 300)).toMatch(/private view/i)
  })
})

describe('MQA-180 — main reports whether the answer actually saw the screen', () => {
  it('derives the verdict from what was really injected, not from the renderer intent flag', () => {
    // The verdict is the injector's own return value, computed from what it put in req.screenContext.
    expect(askStartBody).toMatch(/(?:const|let) screenGrounded = applyAmbientScreenContext\(req, \{/)
    const body = ambientSrc.slice(ambientSrc.indexOf('export function applyAmbientScreenContext'))
    expect(body).toMatch(/if \(req\.mode !== 'answer' \|\| !req\.wantsScreenContext\) return undefined/)
    expect(body).toMatch(/return !!req\.screenContext/)
  })

  it('is true only when screen text was injected, false on a replay with an empty cache, undefined without the flag (behaviour)', () => {
    const run = (
      req: { mode: string; wantsScreenContext?: boolean; screenContext?: string },
      description: string | null
    ) =>
      applyAmbientScreenContext(req, {
        fresh: () => (description === null ? null : { description }),
        redact: false,
        log: () => undefined
      })
    expect(run({ mode: 'answer', wantsScreenContext: true }, 'An editor')).toBe(true)
    expect(run({ mode: 'answer', wantsScreenContext: true }, null)).toBe(false)
    expect(run({ mode: 'answer', wantsScreenContext: true }, '')).toBe(false)
    expect(run({ mode: 'answer' }, 'An editor')).toBeUndefined()
    expect(run({ mode: 'vision', wantsScreenContext: true }, 'An editor')).toBeUndefined()
  })

  it('every stream:meta announcement carries the verdict', () => {
    const sends = indexSrc.match(/send\(IPC\.streamMeta, \{[^}]*\}\)/g) ?? []
    expect(sends.length).toBeGreaterThanOrEqual(1)
    expect(sends.some((s) => /usedScreen: screenGrounded/.test(s))).toBe(true)
    for (const s of sends) {
      expect(s).toMatch(/usedScreen: (?:screenGrounded|true)/)
    }
  })

  it('StreamMeta carries the verdict as an optional field — absent means "no verdict"', () => {
    // Parsed THROUGH, not stripped: an unknown key would be dropped by z.object and the verdict lost.
    const verdict = StreamMetaSchema.parse({ id: 'a', provider: 'anthropic', tier: 'base', usedScreen: false })
    expect(verdict.usedScreen).toBe(false)
    const noVerdict = StreamMetaSchema.parse({ id: 'a', provider: 'anthropic', tier: 'base' })
    expect(noVerdict.usedScreen).toBeUndefined()
    // …and the existing contract still holds.
    expect(StreamMetaSchema.safeParse({ id: 'a', tier: 'base' }).success).toBe(false)
  })

  it('the renderer obeys the verdict instead of its own optimistic flag', () => {
    const onMeta = stateSrc.slice(stateSrc.indexOf('const offMeta = window.toto.onMeta'))
    expect(onMeta.slice(0, 900)).toMatch(/m\.usedScreen/)
  })

  it('announces the degrade instead of silently answering without the screen', () => {
    // Same contract as the live capture path: a screen ask that ends up without the screen says so
    // (App.tsx's captureError banner), it does not just quietly drop the badge.
    expect(askContextSrc).toMatch(/export const SCREEN_CONTEXT_LOST_NOTICE =/)
    expect(askSrc).toMatch(/setCaptureError\(SCREEN_CONTEXT_LOST_NOTICE\)/)
    expect(askSrc).toMatch(/ask\.answer\?\.screenMissed/)
  })
})
