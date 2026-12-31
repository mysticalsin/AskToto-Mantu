import { describe, expect, it, vi } from 'vitest'
import { cancelStaleLive } from './intervention-flow'
import { InterventionGate } from './intervention-gate'
import { ProactiveControls, playbookFingerprint, syncPlaybook } from './proactive-controls'
import { startShadowPregeneration } from './use-intervention-wiring'

// The repo has no React render harness (vitest runs in node), so the hook's effect body is the pure
// syncPlaybook; the hook only supplies refs and the dependency list.
function setup() {
  const gate = new InterventionGate({ meetingStartMs: 1_000 })
  const controls = new ProactiveControls(() => 100_000)
  const baseline: { current: string | null } = { current: null }
  const sync = (settings: Parameters<typeof playbookFingerprint>[0]) =>
    syncPlaybook({ baseline, fingerprint: playbookFingerprint(settings), gate, controls })
  return { gate, controls, baseline, sync }
}

describe('preparing "What to say next" in the background', () => {
  it('waits while a line is still being heard, and starts once it is finished', async () => {
    const gate = new InterventionGate({ meetingStartMs: 1_000 })
    const watermarkRef = { current: { lineCount: 0, at: 0 } }
    const runSpeculative = vi.fn(() => 'run')
    let now = 100_000
    const heard = async (...lines: { text: string; provisional?: boolean }[]): Promise<number> => {
      const args = {
        gate,
        lines: lines.map((line, t) => ({ ...line, t, speaker: 'them' as const })),
        listening: true,
        settings: { providerReady: true, suggestEverySec: 8 },
        anyStreaming: false,
        watermarkRef,
        runSpeculative,
        commitWatermark: ({ lineCount, at }: { lineCount: number; at: number }) => {
          watermarkRef.current = { lineCount, at }
        },
        nowMs: () => now
      }
      await startShadowPregeneration({ current: args }, { current: false })
      return runSpeculative.mock.calls.length
    }
    const first = { text: 'What is the price?' }
    expect(await heard({ text: '…', provisional: true })).toBe(0)
    expect(await heard(first)).toBe(1)
    now += 10_000
    expect(await heard(first, { text: '…', provisional: true })).toBe(1)
    expect(await heard(first, { text: 'And the support?' })).toBe(2)
  })
})

describe('playbook invalidation wiring (G77)', () => {
  it('first fingerprint is baseline (no bump)', () => {
    const { gate, sync } = setup()
    const generation = gate.generation
    expect(sync({ mode: 'sales', modePrompts: { sales: 'a' } })).toBe(false)
    expect(gate.generation).toBe(generation)
    expect(sync({ mode: 'sales', modePrompts: { sales: 'a' } })).toBe(false) // unchanged
    expect(gate.generation).toBe(generation)
  })

  it('fingerprint change bumps scope, clears the ring and cancels the streaming live card', async () => {
    const { gate, controls, sync } = setup()
    sync({ mode: 'sales', modePrompts: { sales: 'a' } })
    controls.commit(controls.reserve(gate.sessionId, 'questions')!, 'what is the price')
    const { snapshot } = await gate.decide('question', { shouldGenerate: true, reason: 'question-detected' }, 't1')
    const snapshotRef = { current: snapshot as typeof snapshot | null }
    const cancel = vi.fn()

    expect(sync({ mode: 'sales', modePrompts: { sales: 'b' } })).toBe(true)

    expect(controls.noveltyOf(gate.sessionId, 'what is the price')).toBe(1)
    expect(gate.isCurrent(snapshot)).toBe(false)
    expect(cancelStaleLive({ gate, snapshotRef, streaming: true, cancel })).toBe(true)
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(gate.records().at(-1)).toMatchObject({ outcome: 'stale-drop', reason: 'live-card-invalidated' })
  })

  it('a changed playbook keeps the trigger budget', () => {
    const { gate, controls, sync } = setup()
    sync({ mode: 'general' })
    for (let i = 0; i < 6; i++) controls.commit(controls.reserve(gate.sessionId, 'questions')!, `q${i} word${i}`)
    sync({ mode: 'sales' })
    expect(controls.reserve(gate.sessionId, 'questions')).toBeNull()
  })
})
