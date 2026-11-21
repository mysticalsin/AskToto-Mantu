import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  applyShownSpeakerRelabel,
  nextRoomLabel,
  savedNotMeRelabel,
  savedThisIsMeRelabel,
  type RelabelLine
} from './owner-line-relabel'

/**
 * Verifier-owned spec for crediting mic lines to the onboarding name.
 * The oracle below is the spec, not a copy of another production helper.
 * A timeout is an infrastructure error: the body runs once more, and a second timeout is reported as infrastructure.
 */

const NAMES = ['Tony', 'Tony Ray', 'You', 'Speaker 1', 'Speaker 2', 'Jane Doe'] as const
const SPEAKERS = ['you', 'them'] as const

function isTimeout(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error)
  return /timed out|timeout/i.test(text)
}

async function runOwned<T>(body: () => T | Promise<T>): Promise<T> {
  try {
    return await body()
  } catch (error) {
    if (!isTimeout(error)) throw error
    try {
      return await body()
    } catch (again) {
      const detail = again instanceof Error ? again.message : String(again)
      throw new Error(`infrastructure: timeout after one retry (${detail})`)
    }
  }
}

/** Spec: an unnamed mic line and a mic line that already carries the typed name are the owner. */
function specOwner(line: RelabelLine, owner: string): boolean {
  if (line.speaker !== 'you') return false
  const name = line.name?.trim() ?? ''
  return !name || name === 'You' || name === owner
}

describe('owner line relabel verifier', () => {
  it('this file does not skip, xfail, or todo', () => {
    const src = readFileSync(new URL(import.meta.url), 'utf8')
    expect(src).not.toMatch(/^\s*(it|test|describe)\.skip\(/m)
    expect(src).not.toMatch(/^\s*xit\(/m)
    expect(src).not.toMatch(/\.todo\(/)
  })

  it('property: This is me moves only the named mic voice onto the onboarding name', async () => {
    await runOwned(() => {
      for (const owner of NAMES) {
        for (const label of ['Speaker 1', 'Speaker 2', 'Jane Doe'] as const) {
          if (label === owner) continue
          const lines: RelabelLine[] = [
            { speaker: 'you' },
            { speaker: 'you', name: label },
            { speaker: 'them', name: 'Speaker 9' },
            { speaker: 'you', name: owner }
          ]
          const relabel = savedThisIsMeRelabel(lines, label, owner)
          expect(relabel, `${owner} / ${label}`).not.toBeNull()
          const next = applyShownSpeakerRelabel(lines, relabel as Record<string, string>)
          expect(next[1].name, `${owner} / ${label}`).toBe(owner)
          expect(next[2].name).toBe('Speaker 9')
          expect(specOwner(next[0], owner) || next[0].name?.startsWith('Speaker ')).toBe(true)
          expect(next).not.toBe(lines)
        }
      }
    })
  })

  it('boundary: no mic line with that label refuses, and an empty map does not copy the array', () => {
    const lines: RelabelLine[] = [{ speaker: 'them', name: 'Speaker 1' }, { speaker: 'you', name: 'Speaker 2' }]
    expect(savedThisIsMeRelabel(lines, 'Speaker 1', 'Tony')).toBeNull()
    expect(savedThisIsMeRelabel(lines, 'Speaker 2', 'Tony')).toEqual({
      'Speaker 2': 'Tony',
      '': 'Speaker 3',
      Tony: 'Speaker 3'
    })
    expect(savedNotMeRelabel([{ speaker: 'them', name: 'Speaker 1' }], 'Tony')).toBeNull()
    expect(savedNotMeRelabel([{ speaker: 'you' }], 'Tony')).toEqual({ '': 'Speaker 1', Tony: 'Speaker 1' })
    expect(nextRoomLabel([])).toBe('Speaker 1')
    expect(nextRoomLabel([{ name: 'Speaker 4' }, { name: 'Jane' }])).toBe('Speaker 5')
    expect(applyShownSpeakerRelabel(lines, {})).toBe(lines)
    const them = [{ speaker: 'them' }]
    expect(applyShownSpeakerRelabel(them, { '': 'Speaker 3' })).toBe(them)
  })

  it('a timeout is an infrastructure error after one retry', async () => {
    let calls = 0
    await expect(
      runOwned(() => {
        calls += 1
        throw new Error('test timed out')
      })
    ).rejects.toThrow(/infrastructure: timeout after one retry/)
    expect(calls).toBe(2)
  })
})
