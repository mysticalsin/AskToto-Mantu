/**
 * app-disregard.contract.test.ts — source-contract test for MQA-030 (docs/qa/BUG-LEDGER.md): on a profile
 * with no AI provider, "Disregard" silently KEPT the meeting. maybeFireRecap's keyless branch persisted the
 * transcript through saveMeetingNow — the LEAVE-path saver, which deliberately writes neither savedPath nor
 * savingPromiseRef — so discardMeeting read null from both, skipped Main's durable-delete request and native
 * confirmation entirely, and the .md stayed on disk, brain-ingested and, with publishing on, mirrored to the
 * wiki. The user's explicit "throw this away" did nothing, with no dialog and no error.
 *
 * There is no component-test harness for App.tsx anywhere in this repo (vitest runs the `node` environment,
 * no jsdom/testing-library), so this follows the established structural-proof pattern of
 * App.local-gates.test.ts / pinned-agent-boundary.contract.test.ts: readFileSync + regex over the real
 * source. It pins the whole chain — the keyless save reports its path, the live saver publishes it, and
 * discardMeeting sends that path through Main's confirmed-delete route before retiring the owner's draft —
 * since any one link going missing reopens the same silent-keep hole.
 *
 * Anchors are function names and branch conditions, never line numbers, so unrelated reordering is safe.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'
import { sourceIndexOf } from '../../../scripts/lib/source-layout'

const source = readFileSync(join(__dirname, 'App.tsx'), 'utf8')

/** Source slice from `start` up to (excluding) the next `end`. Throws loudly if either anchor moved. */
function blockBetween(start: string, end: string): string {
  const from = sourceIndexOf(source, start)
  if (from === -1) throw new Error(`app-disregard.contract.test.ts anchor not found (source moved?): ${start}`)
  const to = sourceIndexOf(source, end, from + 1)
  if (to === -1) throw new Error(`app-disregard.contract.test.ts end anchor not found after "${start}": ${end}`)
  return source.slice(from, to)
}

/** Drops `//` comment lines, so a "don't do X" assertion tests the code and not the prose explaining it. */
function code(block: string): string {
  return block
    .split('\n')
    .filter((l) => !l.trim().startsWith('//'))
    .join('\n')
}

// Blocks are resolved inside each test, never at module scope: a missing anchor must fail the ONE link it
// belongs to, rather than collapsing the whole file into a single collection error that hides which part of
// the chain regressed.
describe("MQA-030 — a keyless profile's auto-saved transcript is reachable by Disregard", () => {
  it('the no-provider branch saves through the live saver, not the fire-and-forget leave-path saver', () => {
    // canSummarize covers providerReady OR local summary/fallback readiness — keyless still hits this
    // branch when none of those are true.
    const keylessBranch = blockBetween('if (!canSummarize) {', 'setRecapSkipped(false)')
    expect(keylessBranch).toMatch(
      /saveLiveMeetingNowRef\.current\?\.\(listen\.getLines\(\), meetingStartRef\.current, ''\)/
    )
    // The old bug: saveMeetingNow(Ref) here reports nothing back to the live session, so Disregard
    // has no path to delete.
    expect(code(keylessBranch)).not.toMatch(/saveMeetingNowRef\.current/)
  })

  it('saveMeetingNow resolves to the path it wrote so a live caller can pin it', () => {
    const saveMeetingNowBlock = blockBetween(
      'const saveMeetingNow = useCallback(',
      '// Same durable save, but for a meeting'
    )
    expect(saveMeetingNowBlock).toMatch(/\): Promise<string \| null> =>/)
    expect(saveMeetingNowBlock).toMatch(/const r = await window\.toto\.saveTranscript\(payload\)\s+return r\.path/)
  })

  it('the live saver publishes the save through savingPromiseRef and the live session state', () => {
    const liveSaverBlock = blockBetween(
      'const saveLiveMeetingNow = useCallback(',
      'saveLiveMeetingNowRef.current = saveLiveMeetingNow'
    )
    expect(liveSaverBlock).toMatch(/savingPromiseRef\.current = p/)
    expect(liveSaverBlock).toMatch(/savedRef\.current = String\(started\)/)
    expect(liveSaverBlock).toMatch(/setSavedPath\(path\)/)
    // Still honours saveMeetingNow's don't-pollute-the-next-session contract: a save landing after the
    // user started the next meeting must not claim the old path.
    expect(liveSaverBlock).toMatch(/meetingStartRef\.current === started/)
  })

  it('discardMeeting confirms deletion of the exact saved file before retiring its draft', () => {
    const discardBlock = blockBetween('const discardMeeting = useCallback(', 'const toggleTranscript = useCallback(')
    expect(discardBlock).toMatch(/savingPromiseRef\.current \? await savingPromiseRef\.current : null/)
    expect(discardBlock).toMatch(/const path = inFlightPath \?\? savedPath/)
    expect(discardBlock).toMatch(
      /window\.toto\.discardSavedTranscript\(\s*started,\s*defaultMeetingTitle\(listen\.lines, mode\),\s*path && !priorDeletedPaths\.includes\(path\) \? path : undefined\s*\)/
    )
    expect(discardBlock).toMatch(/const discarded = await window\.toto\.discardDraftTranscript\(started\)/)
    // The executable outcome, retry receipts and owner-change behavior are covered by
    // app-recap-lifecycle.test.ts against this callback body.
  })
})

describe('INV-28 Stop and the other transcript saves write the durable document', () => {
  it('INV-28 save sites pass listen.getLines(), not the capped listen.lines array', () => {
    const recap = blockBetween('const maybeFireRecap = useCallback(() => {', 'const preferLocalSummary =')
    const saves = recap.match(/saveLiveMeetingNowRef\.current\?\.\(listen\.[^,]*,/g) ?? []
    expect(saves).toHaveLength(3)
    expect(saves.every((call) => call.includes('listen.getLines(),'))).toBe(true)
    expect(saves.some((call) => call.includes('listen.lines'))).toBe(false)

    const manual = blockBetween('const manualSave = useCallback(async (): Promise<void> => {', 'const answerStreaming')
    expect(manual).toContain('const lines = [...listen.getLines()]')
    expect(manual).not.toContain('[...listen.lines]')

    const autosave = blockBetween('const autosaveLinesRef = useRef(', 'return startDraftAutosave(')
    expect(autosave).toContain('useRef(listen.getLines())')
    expect(autosave).toContain('autosaveLinesRef.current = listen.getLines()')
    expect(autosave).not.toContain('listen.lines')

    const exitSave = blockBetween(
      'const persistLiveMeetingOnExit = useCallback(',
      'const persistAndRetireLiveMeeting = useCallback('
    )
    expect(exitSave).toContain('retiring ? retiring.readLines() : [...listen.getLines()]')
    expect(exitSave).not.toContain('[...listen.lines]')

    // The review-effect create is the same write when Stop has not claimed the meeting yet.
    const reviewCreate = blockBetween(
      'A definitive failure releases the claim so this save can run.',
      'const doSave = async ()'
    )
    expect(reviewCreate).toContain('const lines = [...listen.getLines()]')
    expect(reviewCreate).not.toContain('[...listen.lines]')
  })
})
