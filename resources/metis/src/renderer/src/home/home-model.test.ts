import { describe, expect, it } from 'vitest'
import { CONV_A, CONV_B, CONV_C, syntheticSnapshot, USER_ASSISTANT } from './__fixtures__/home-snapshot'
import {
  cueViews,
  endedSentence,
  homeDetailPlaceholder,
  homeSections,
  listKeyTarget,
  rowLabel,
  rowsInOrder
} from './home-model'

const NOW = new Date(2026, 9, 25, 12, 0).getTime()

describe('Home view model (G51)', () => {
  it('pinned first, then recent newest first; archived hidden until asked for', () => {
    const s = homeSections(syntheticSnapshot(), { showArchived: false, assistantId: null })
    expect(s.pinned.map((r) => r.id)).toEqual([CONV_B])
    expect(s.recent.map((r) => r.id)).toEqual([CONV_A])
    expect(rowsInOrder(s).map((r) => r.id)).toEqual([CONV_B, CONV_A])
    const all = homeSections(syntheticSnapshot(), { showArchived: true, assistantId: null })
    expect(all.recent.map((r) => r.id)).toEqual([CONV_A, CONV_C])
  })

  it('unread comes from main’s items, never from a count of its own', () => {
    const s = homeSections(syntheticSnapshot(), { showArchived: false, assistantId: null })
    const a = s.recent[0]
    expect(a.unread).toBe(true)
    expect(a.unreadTurns).toBe(2)
    expect(s.unreadShown).toBe(1)
    // The archived unread conversation does not count toward its assistant's badge.
    expect(s.assistants.find((x) => x.assistantId === 'sys-sales')?.unreadConversations).toBe(1)
  })

  it('assistants: pinned first, then by unread; the filter narrows the list to one assistant', () => {
    const s = homeSections(syntheticSnapshot(), { showArchived: false, assistantId: null })
    expect(s.assistants.map((a) => a.assistantId)).toEqual([USER_ASSISTANT, 'sys-sales'])
    const only = homeSections(syntheticSnapshot(), { showArchived: false, assistantId: USER_ASSISTANT })
    expect(rowsInOrder(only).map((r) => r.id)).toEqual([CONV_B])
  })

  it('an empty conversation list does not ask for a pick', () => {
    expect(homeDetailPlaceholder(false)).toBe('No conversation to read yet.')
    expect(homeDetailPlaceholder(true)).toBe('Pick a conversation to read it here.')
  })

  it('names come from the assistant list; an unknown assistant reads as a neutral word, never a guess', () => {
    const s = homeSections(syntheticSnapshot({ assistants: [], assistantsAvailable: false }), {
      showArchived: false,
      assistantId: null
    })
    expect(rowsInOrder(s).map((r) => r.title)).toEqual(['Conversation', 'Conversation'])
  })

  it('the selected row follows main’s selection', () => {
    const snap = syntheticSnapshot()
    snap.workspace.selectedConversationId = CONV_A
    const s = homeSections(snap, { showArchived: false, assistantId: null })
    expect(
      rowsInOrder(s)
        .filter((r) => r.selected)
        .map((r) => r.id)
    ).toEqual([CONV_A])
  })

  it('each row has a full VoiceOver sentence: name, unread, state and time', () => {
    const s = homeSections(syntheticSnapshot(), { showArchived: true, assistantId: null })
    const [a, c] = s.recent
    expect(rowLabel({ ...a, updatedAt: NOW - 60_000 }, NOW, 'en-US')).toMatch(/^Sales\. 2 unread replies\. Updated /)
    expect(rowLabel({ ...c, updatedAt: NOW - 26 * 3600_000 }, NOW, 'en-US')).toBe(
      'Sales. 1 unread reply. Archived. Ended. Updated Yesterday.'
    )
    expect(endedSentence('assistant-archived')).toBe('Its assistant is archived.')
  })

  it('cues say what is known, in words, never by colour alone', () => {
    expect(cueViews(syntheticSnapshot().cues).map((c) => c.text)).toEqual(['Sales', 'No meeting', 'Quiet off'])
    const live = cueViews({
      role: { assistantId: 'sys-sales', name: null },
      meeting: 'recording',
      quiet: { mode: 'calls-and-screen-sharing', active: true, share: 'sharing' }
    })
    expect(live.map((c) => c.text)).toEqual(['Role unknown', 'Recording', 'Quiet now'])
    expect(live.map((c) => c.tone)).toEqual(['neutral', 'live', 'quiet'])
    expect(cueViews({ role: null, meeting: 'idle', quiet: { mode: 'always', active: false, share: 'unknown' } })[0].text).toBe(
      'No role'
    )
    const unknownShare = cueViews({
      role: null,
      meeting: 'idle',
      quiet: { mode: 'calls-and-screen-sharing', active: true, share: 'unknown' }
    }).find((cue) => cue.key === 'quiet')
    expect(unknownShare?.text).toBe("Can't see sharing")
    expect(unknownShare?.label).toBe(
      'Quiet mode is on. This computer cannot tell when a screen is being shared, so it stays on until that can be ruled out.'
    )
    for (const cue of live) expect(cue.label).toMatch(/\.$/)
  })

  it('arrow keys move through the list and stop at its ends', () => {
    expect(listKeyTarget('ArrowDown', -1, 3)).toBe(0)
    expect(listKeyTarget('ArrowDown', 2, 3)).toBe(2)
    expect(listKeyTarget('ArrowUp', 0, 3)).toBe(0)
    expect(listKeyTarget('ArrowUp', -1, 3)).toBe(2)
    expect(listKeyTarget('End', 0, 3)).toBe(2)
    expect(listKeyTarget('Home', 2, 3)).toBe(0)
    expect(listKeyTarget('a', 1, 3)).toBeNull()
    expect(listKeyTarget('ArrowDown', 0, 0)).toBeNull()
  })

  it('copy has no em dash', () => {
    const texts = [
      ...cueViews({ role: null, meeting: 'recording', quiet: { mode: 'always', active: true, share: 'unknown' } }).flatMap((c) => [
        c.text,
        c.label
      ]),
      endedSentence(null),
      endedSentence('superseded')
    ]
    for (const text of texts) expect(text).not.toContain('—')
  })
})
