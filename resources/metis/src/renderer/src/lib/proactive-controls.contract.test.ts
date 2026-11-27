import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../test-helpers/module-source'

const IMPORT_OF_CONTROLS = /from\s+['"][^'"]*proactive-controls['"]/

describe('proactive controls contract (G77)', () => {
  it('direct ask and quiet-release paths do not import proactive-controls', () => {
    for (const specifier of ['./ask-start', './ask-context', './ask-types', './quiet-release', '../state']) {
      const { text } = readModuleSource(__dirname, specifier)
      expect(IMPORT_OF_CONTROLS.test(text), specifier).toBe(false)
    }
  })

  it('only the question flow and its hook import proactive-controls', () => {
    expect(IMPORT_OF_CONTROLS.test(readModuleSource(__dirname, './intervention-flow').text)).toBe(true)
    expect(IMPORT_OF_CONTROLS.test(readModuleSource(__dirname, './use-intervention-wiring').text)).toBe(true)
  })

  it('shadow pre-generation is not subject to the question controls', () => {
    const { text } = readModuleSource(__dirname, './intervention-flow')
    const shadow = text.slice(text.indexOf('export async function runShadowFlow'))
    expect(shadow.includes('controls')).toBe(false)
  })

  it('App.tsx, index.ts, ipc.ts, preload/index.ts line counts are not above the G70 tip baseline', () => {
    const baseline: Array<[string, number]> = [
      ['../App', 4571],
      ['../../../main/index', 9808],
      ['../../../shared/ipc', 2181],
      ['../../../preload/index', 800]
    ]
    for (const [specifier, max] of baseline) {
      const { text } = readModuleSource(__dirname, specifier)
      expect(text.split('\n').length - 1, specifier).toBeLessThanOrEqual(max)
    }
  })

  it('never logs trigger text or the playbook fingerprint', () => {
    for (const specifier of ['./proactive-controls', './intervention-flow']) {
      const { text } = readModuleSource(__dirname, specifier)
      expect(/console\.|report\(/.test(text), specifier).toBe(false)
    }
  })
})

describe('merge of azure/main keeps R7B fixes and the owner defaults', () => {
  it('auto-record follows the meeting-phase listening decision, not a flag set after it', () => {
    const index = readModuleSource(__dirname, '../../../main/index').text
    const start = index.indexOf('function setListeningActive')
    const end = index.indexOf('function bindMeetingPhaseSideEffects')
    const body = index.slice(start, end)
    const note = body.indexOf('meetingAutoStart.noteListening(on)')
    const early = body.indexOf('if (listeningActive === on) return')
    expect(note).toBeGreaterThan(-1)
    expect(early).toBeGreaterThan(note)
  })

  it('a saved meeting keeps the measured duration R7B records', () => {
    const ipc = readModuleSource(__dirname, '../../../shared/ipc').text
    const summary = ipc.slice(ipc.indexOf('export interface MeetingSummary'), ipc.indexOf('export interface RecallHit'))
    expect(summary).toContain('durationMs?: number')
    const app = readModuleSource(__dirname, '../App').text
    expect(app).toContain('durationMs: storedMeetingDurationMs')
  })

  it('an empty stopped answer says it was stopped', () => {
    const answer = readModuleSource(__dirname, '../components/Answer').text
    expect(answer).toContain('Stopped before an answer.')
  })
})
