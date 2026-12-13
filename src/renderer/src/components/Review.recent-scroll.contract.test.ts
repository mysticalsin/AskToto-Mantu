import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../test-helpers/module-source'

/**
 * UX-12. Review's recent-meetings list sits inside Panel, which is already the scroller.
 * A second overflow-y box traps the wheel. Clipped titles keep the full string in title.
 */
const review = readModuleSource(__dirname, './Review').text.replace(/\r\n/g, '\n')
const panel = readModuleSource(__dirname, './Panel').text.replace(/\r\n/g, '\n')
const recall = readModuleSource(__dirname, './RecallView').text.replace(/\r\n/g, '\n')
const cue = readModuleSource(__dirname, './live-coach/CueCard').text.replace(/\r\n/g, '\n')

function recentBlock(source: string): string {
  const marker = '{/* Recent meetings list */}'
  const start = source.indexOf(marker)
  if (start < 0) throw new Error('Recent meetings list marker missing')
  return source.slice(start)
}

/** The list box is the first div after the visible label, not the comment or the heading row. */
function listContainerClass(block: string): string {
  const labelAt = block.indexOf('/> Recent meetings')
  if (labelAt < 0) throw new Error('Recent meetings label missing')
  const divAt = block.indexOf('<div', labelAt)
  const match = /className="([^"]*)"/.exec(block.slice(divAt))
  if (!match?.[1]) throw new Error('recent meetings container class missing')
  return match[1]
}

/** Opening tag of the element whose text node is the full title, not a sliced copy. */
function titleOpeningTag(block: string): string {
  const child = block.search(/\{item\.title\}\s*<\/span>/)
  if (child < 0) throw new Error('recent meeting title text missing')
  const span = block.lastIndexOf('<span', child)
  const end = block.indexOf('>', span)
  if (span < 0 || end < 0) throw new Error('recent meeting title tag missing')
  return block.slice(span, end + 1)
}

function openingTag(block: string, token: string): string {
  const at = block.indexOf(token)
  if (at < 0) throw new Error(`missing ${token}`)
  const span = block.lastIndexOf('<span', at)
  const div = block.lastIndexOf('<div', at)
  const start = Math.max(span, div)
  const end = block.indexOf('>', start)
  if (start < 0 || end < 0 || end > at) throw new Error(`tag before ${token} missing`)
  return block.slice(start, end + 1)
}

describe('UX-12 recent meetings use the panel scroller', () => {
  const block = recentBlock(review)

  it('gives recent meetings no overflow box of their own', () => {
    const cls = listContainerClass(block)
    expect(cls).toContain('rounded-xl')
    expect(cls).toContain('border')
    expect(cls).not.toMatch(/\boverflow-/)
    expect(cls).not.toContain('scroll-thin')
    expect(cls).not.toContain('max-h-')
    expect(cls).not.toContain('220px')
    expect(block).not.toMatch(/overflow-y-auto|overflow-y-scroll|overflow-auto|overflowY/)
    expect(block).not.toContain('max-h-[220px]')
    expect(block).toContain('groupByDate(recentMeetings)')
    expect(panel).toMatch(/\boverflow-y-auto\b/)
    expect(panel).toContain('data-panel-scroll')
    expect(recall).toContain('scroll-thin min-h-0 flex-1 overflow-y-auto')
  })

  it('puts the full recent-meeting title on the truncated title, at 11px or larger', () => {
    const title = titleOpeningTag(block)
    expect(title).toContain('truncate')
    expect(title).toMatch(/title=\{\s*item\.title\s*\}/)
    expect(title).not.toMatch(/item\.title\.(?:slice|substring|trim)/)
    expect(title).toContain('text-[12px]')
    expect(openingTag(block, '{friendlyDate(date)}')).toContain('text-[11px]')
    expect(openingTag(block, '{meetingTime(item.date)}')).toContain('text-[11px]')
    expect(openingTag(block, '{meetingLengthLabel(item)}')).toContain('text-[11px]')
    expect(block).not.toMatch(/text-\[(?:9|10)px\]/)
  })

  it('puts the full string on history titles, chips, the search snippet, and the cue citation', () => {
    expect(recall).toMatch(/<span\s+title=\{m\.title\}/)
    expect(recall).toMatch(/title=\{t\}/)
    expect(recall).toMatch(/title=\{hit\.snippet\}/)
    expect(cue).toMatch(/title=\{cue\.citation\}/)
    expect(recall).not.toMatch(/m\.title\.(?:slice|substring|trim)/)
    expect(recall).not.toMatch(/hit\.snippet\.(?:slice|substring|trim)/)
    expect(cue).not.toMatch(/cue\.citation\.(?:slice|substring|trim)/)
    expect(recall).not.toMatch(/text-\[(?:9|10)px\]/)
    expect(cue).not.toMatch(/text-\[(?:9|10)px\]/)
    expect(cue).toContain('data-cue-citation')
    expect(cue).toContain('max-w-[180px]')
    expect(cue).toContain('text-[11px]')
  })
})
