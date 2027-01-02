import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DailyDigestSummary, VoiceMemoRecord } from '@shared/meeting-workflows'
import { mountComponent, provideContext, resetContexts, textOf, type Mounted } from '../test-helpers/hook-runtime'
import { ConfirmContext } from '../ui/confirm-context'
import { DailyDigestPanel, type DailyDigestPanelProps } from './DailyDigestPanel'

vi.mock('react', async (original) =>
  (await import('../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const memo = (id: string, createdAt: string, transcript: string): VoiceMemoRecord => ({
  id,
  createdAt,
  transcript,
  title: `Note ${id}`,
  durationSec: 15,
  source: 'desktop',
  tags: []
})
const TODAY = memo('memo-today', '2026-12-29T15:00:00.000Z', 'A long spoken note that ends with these last words')
const OLDER = memo('memo-older', '2026-12-20T15:00:00.000Z', 'An older note that ends with the older words')

const DIGEST: DailyDigestSummary = {
  date: '2026-12-29',
  meetingCount: 0,
  memoCount: 1,
  dictationCount: 0,
  totalWords: 9,
  markdown: '',
  blocks: [
    {
      slotStart: '10:00',
      slotEnd: '10:15',
      slotStartMs: 0,
      wordCount: 9,
      entries: [
        {
          id: TODAY.id,
          kind: 'memo',
          title: TODAY.title,
          timestamp: TODAY.createdAt,
          wordCount: 9,
          preview: 'A long spoken note...'
        }
      ]
    }
  ]
}

let mounted: Mounted<DailyDigestPanelProps> | null = null

afterEach(() => {
  mounted?.unmount()
  mounted = null
  resetContexts()
  vi.unstubAllGlobals()
})

function setup(answer: boolean, earlier = [OLDER]) {
  let stored = [TODAY, ...earlier]
  const deleteVoiceMemo = vi.fn(async (id: string) => {
    stored = stored.filter((m) => m.id !== id)
    return { ok: true }
  })
  vi.stubGlobal('window', { toto: { meetingWorkflows: { listVoiceMemos: async () => stored, deleteVoiceMemo } } })
  const confirm = vi.fn(async (_input: unknown) => answer)
  provideContext(ConfirmContext, confirm)
  const onChanged = vi.fn()
  mounted = mountComponent<DailyDigestPanelProps>(DailyDigestPanel, { digest: DIGEST, onChanged })
  return { panel: mounted, deleteVoiceMemo, confirm, onChanged }
}

async function press(panel: Mounted<DailyDigestPanelProps>, label: string, nth = 0): Promise<void> {
  const button = panel.all().filter((e) => e.type === 'button' && textOf(e).trim() === label)[nth]
  if (!button) throw new Error(`no button "${label}"`)
  ;(button.props.onClick as () => void)()
  await panel.settle()
}

describe('DailyDigestPanel voice memos', () => {
  it('reads a memo in full, and reads and deletes an earlier one after a question', async () => {
    const t = setup(true)
    expect(t.panel.text()).not.toContain('these last words')
    await press(t.panel, 'Show all')
    expect(t.panel.text()).toContain('these last words')

    await press(t.panel, 'Earlier memos')
    expect(t.panel.text()).toContain(OLDER.title)
    await press(t.panel, 'Show all')
    expect(t.panel.text()).toContain('the older words')

    await press(t.panel, 'Delete', 1)
    expect(t.confirm).toHaveBeenCalledTimes(1)
    expect(t.deleteVoiceMemo).toHaveBeenCalledWith(OLDER.id)
    expect(t.panel.text()).not.toContain(OLDER.title)
    expect(t.onChanged).toHaveBeenCalledTimes(1)
  })

  it('draws a long list of earlier memos in steps', async () => {
    const many = Array.from({ length: 120 }, (_, i) => ({ ...OLDER, id: `older-${i}`, title: `Older memo ${i}.` }))
    const t = setup(true, many)
    await press(t.panel, 'Earlier memos')
    expect(t.panel.text()).toContain('Older memo 49.')
    expect(t.panel.text()).not.toContain('Older memo 50.')
    await press(t.panel, 'Show more of 120 memos')
    expect(t.panel.text()).toContain('Older memo 99.')
    await press(t.panel, 'Show more of 120 memos')
    expect(t.panel.text()).toContain('Older memo 119.')
    expect(t.panel.text()).not.toContain('Show more')
  })

  it('deletes nothing when the answer is no', async () => {
    const t = setup(false)
    await press(t.panel, 'Delete')
    expect(t.confirm).toHaveBeenCalledTimes(1)
    expect(t.deleteVoiceMemo).not.toHaveBeenCalled()
    expect(t.panel.text()).toContain(TODAY.title)
  })
})
