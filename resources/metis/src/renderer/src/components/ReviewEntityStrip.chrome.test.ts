/**
 * Review name chips (METIS-SIMPLE-08). "In this meeting" and "Correct name" stay available to
 * assistive tech and are not printed as lines above the chips or the rename field.
 *
 * Vitest runs in node, so the rendered markup is parsed into a small document and queried with
 * the DOM methods a screen-reader check would use (querySelector, getAttribute, textContent).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactElement } from 'react'
import { MeetingExtractionSchema, type BrainRead, type BrainStatus, type MeetingExtraction } from '@shared/brain'
import { ReviewEntityStrip } from './ReviewEntityStrip'
import { Chip } from './ui'

const src = readFileSync(join(__dirname, 'ReviewEntityStrip.tsx'), 'utf8')
const FILE = 'synthetic-meeting.txt'

const extraction = (): MeetingExtraction =>
  MeetingExtractionSchema.parse({
    account: { name: 'Northwind Fixture', sector: 'other', confidence: 'EXTRACTED' },
    people: [
      { name: 'Ada North', role: null, org: null, confidence: 'INFERRED' },
      { name: 'Quinn Fixture', role: null, org: null, confidence: 'AMBIGUOUS' },
      { name: 'Unmatched Person', role: null, org: null, confidence: 'EXTRACTED' }
    ],
    deal: { name: 'Fixture Renewal', stage: 'discovery' }
  })

const brainRead = {
  people: [
    { id: 'ada-north', name: 'Ada North', aliases: [] },
    { id: 'quinn-fixture', name: 'Quinn Fixture', aliases: [] }
  ],
  accounts: [{ id: 'northwind-fixture', name: 'Northwind Fixture', aliases: [] }],
  deals: [{ id: 'fixture-renewal', name: 'Fixture Renewal', aliases: [] }]
} as unknown as BrainRead

const brainStatus = {
  meetings: 1,
  ingestedFiles: [FILE],
  people: 2,
  accounts: 1,
  deals: 1,
  nodes: 0,
  edges: 0,
  warnings: 0,
  revision: 1
} as BrainStatus

const fixture = {
  status: brainStatus as BrainStatus | null,
  extraction: extraction() as MeetingExtraction | null,
  read: brainRead
}

type El = { type: unknown; props: Record<string, unknown> }

const host = vi.hoisted(() => {
  type Slot = { value: unknown }
  type Effect = { deps?: readonly unknown[]; cleanup?: () => void; run: () => void | (() => void) }
  let slots: Slot[] = []
  let cursor = 0
  let effects: Effect[] = []
  let effectCursor = 0
  const pending: Array<() => void> = []
  const sameDeps = (a?: readonly unknown[], b?: readonly unknown[]): boolean =>
    !!a && !!b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]))
  return {
    useState<T>(initial: T): [T, (value: T | ((previous: T) => T)) => void] {
      const index = cursor++
      if (!slots[index]) slots[index] = { value: initial }
      const slot = slots[index]
      return [
        slot.value as T,
        (value) => {
          slot.value = typeof value === 'function' ? (value as (previous: T) => T)(slot.value as T) : value
        }
      ]
    },
    useEffect(run: () => void | (() => void), deps: readonly unknown[]): void {
      const index = effectCursor++
      const existing = effects[index]
      if (!existing) {
        const created: Effect = { run, deps }
        effects[index] = created
        pending.push(() => {
          created.cleanup = created.run() || undefined
        })
        return
      }
      if (!sameDeps(existing.deps, deps)) {
        existing.deps = deps
        existing.run = run
        pending.push(() => {
          existing.cleanup?.()
          existing.cleanup = existing.run() || undefined
        })
      }
    },
    begin(): void {
      cursor = 0
      effectCursor = 0
    },
    async flush(): Promise<void> {
      while (pending.length) {
        const work = pending.splice(0)
        for (const job of work) job()
      }
      for (let i = 0; i < 20; i++) await Promise.resolve()
    },
    reset(): void {
      for (const effect of effects) effect.cleanup?.()
      slots = []
      cursor = 0
      effects = []
      effectCursor = 0
      pending.length = 0
    }
  }
})

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useState: host.useState,
  useEffect: host.useEffect
}))

const isEl = (node: unknown): node is El =>
  typeof node === 'object' && node !== null && 'props' in node && 'type' in node

const textOf = (node: unknown): string =>
  typeof node === 'string' || typeof node === 'number'
    ? String(node)
    : Array.isArray(node)
      ? node.map(textOf).join('')
      : isEl(node)
        ? textOf(node.props.children)
        : ''

const walk = (node: unknown, visit: (el: El) => void): void => {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit)
    return
  }
  if (!isEl(node)) return
  visit(node)
  walk(node.props.children, visit)
}

const clickChip = (tree: unknown, name: string): void => {
  let chip: El | undefined
  walk(tree, (el) => {
    if (el.type === Chip && textOf(el).includes(name)) chip = el
  })
  const onClick = chip?.props.onClick as (() => void) | undefined
  if (!onClick) throw new Error(`No chip named ${name}`)
  onClick()
}

const setDraft = (tree: unknown, value: string): void => {
  let input: El | undefined
  walk(tree, (el) => {
    if (el.type === 'input' && el.props.type !== 'checkbox') input = el
  })
  const onChange = input?.props.onChange as ((event: { target: { value: string } }) => void) | undefined
  if (!onChange) throw new Error('Rename field is not open')
  onChange({ target: { value } })
}

class DomElement {
  readonly children: Array<DomElement | string> = []
  parentElement: DomElement | null = null
  constructor(
    readonly tag: string,
    readonly attrs: Record<string, string>
  ) {}
  getAttribute(name: string): string | null {
    return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null
  }
  get textContent(): string {
    return this.children.map((child) => (typeof child === 'string' ? child : child.textContent)).join('')
  }
  querySelectorAll(selector: string): DomElement[] {
    const found: DomElement[] = []
    const visit = (el: DomElement): void => {
      for (const child of el.children) {
        if (typeof child === 'string') continue
        if (matches(child, selector)) found.push(child)
        visit(child)
      }
    }
    visit(this)
    return found
  }
  querySelector(selector: string): DomElement | null {
    return this.querySelectorAll(selector)[0] ?? null
  }
}

const VOID = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr'
])

const decode = (value: string): string =>
  value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")

const parseAttrs = (raw: string): Record<string, string> => {
  const attrs: Record<string, string> = {}
  const re = /([^\s=/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|(\S+)))?/g
  for (const match of raw.matchAll(re)) {
    attrs[match[1]] = decode(match[2] ?? match[3] ?? match[4] ?? '')
  }
  return attrs
}

const matches = (el: DomElement, selector: string): boolean => {
  let rest = selector.trim()
  const tag = /^[a-zA-Z][\w-]*/.exec(rest)
  if (tag) {
    if (el.tag !== tag[0].toLowerCase()) return false
    rest = rest.slice(tag[0].length)
  }
  if (!rest) return tag !== null
  const parts = rest.match(/\[[^\]]+\]/g)
  if (!parts || parts.join('') !== rest) return false
  return parts.every((part) => {
    const body = part.slice(1, -1)
    const eq = body.indexOf('=')
    if (eq === -1) return el.getAttribute(body) !== null
    const name = body.slice(0, eq).trim()
    let value = body.slice(eq + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    return el.getAttribute(name) === value
  })
}

/** Parse rendered markup into a document. The root's children are the component's elements. */
const parseDocument = (html: string): DomElement => {
  const root = new DomElement('#document', {})
  const stack = [root]
  const re = /<!--[\s\S]*?-->|<([a-zA-Z][\w:-]*)([^>]*)>|<\/([a-zA-Z][\w:-]*)>|([^<]+)/g
  for (const match of html.matchAll(re)) {
    if (match[0].startsWith('<!--')) continue
    if (match[1]) {
      const tag = match[1].toLowerCase()
      const el = new DomElement(tag, parseAttrs(match[2]))
      const parent = stack[stack.length - 1]
      el.parentElement = parent
      parent.children.push(el)
      const selfClosing = /\/\s*$/.test(match[2]) || VOID.has(tag)
      if (!selfClosing) stack.push(el)
      continue
    }
    if (match[3]) {
      const tag = match[3].toLowerCase()
      while (stack.length > 1 && stack[stack.length - 1].tag !== tag) stack.pop()
      if (stack.length > 1) stack.pop()
      continue
    }
    if (match[4]) stack[stack.length - 1].children.push(decode(match[4]))
  }
  return root
}

const NAME_ROLES = new Set(['group', 'region', 'button', 'textbox', 'checkbox', 'link', 'img'])

/** A generic div does not expose aria-label. Inputs, buttons, and named roles do. */
const exposesName = (el: DomElement): boolean => {
  if (el.tag === 'input' || el.tag === 'button' || el.tag === 'textarea' || el.tag === 'select' || el.tag === 'a') {
    return true
  }
  const role = el.getAttribute('role')
  return role !== null && NAME_ROLES.has(role)
}

const accessibleName = (el: DomElement | null): string => {
  if (!el || !exposesName(el)) return ''
  const labelled = el.getAttribute('aria-label')?.trim()
  if (labelled) return labelled
  if (el.tag === 'input' && el.getAttribute('type') === 'checkbox' && el.parentElement?.tag === 'label') {
    return el.parentElement.textContent.replace(/\s+/g, ' ').trim()
  }
  if (el.tag === 'button') return el.textContent.replace(/\s+/g, ' ').trim()
  return ''
}

const documentOf = (tree: ReactElement): DomElement => parseDocument(renderToStaticMarkup(tree))

const rowOf = (document: DomElement): DomElement | null =>
  document.querySelector('[aria-label="Dismiss"]')?.parentElement ?? null

const renameField = (document: DomElement): DomElement | null =>
  document.querySelectorAll('input').find((el) => el.getAttribute('type') !== 'checkbox') ?? null

const buttonNamed = (document: DomElement, name: string): DomElement | undefined =>
  document.querySelectorAll('button').find((el) => el.textContent.includes(name))

const renderStrip = async (file: string | null): Promise<ReactElement | null> => {
  host.begin()
  ReviewEntityStrip({ file })
  await host.flush()
  host.begin()
  return ReviewEntityStrip({ file }) as ReactElement | null
}

const rerender = (file: string | null = FILE): ReactElement | null => {
  host.begin()
  return ReviewEntityStrip({ file }) as ReactElement | null
}

describe('Review name chip source', () => {
  it('puts "In this meeting" on an aria-label', () => {
    expect(src.match(/aria-label="In this meeting"/g)).toEqual(['aria-label="In this meeting"'])
  })

  it('puts "Correct name" on an aria-label', () => {
    expect(src.match(/aria-label="Correct name"/g)).toEqual(['aria-label="Correct name"'])
  })

  it('does not print the meeting eyebrow as text', () => {
    expect(src).not.toMatch(/\/>\s*In this meeting\s*</)
    expect(src).not.toMatch(/>\s*In this meeting\s*</)
  })

  it('does not print the rename line as text', () => {
    expect(src).not.toMatch(/\/>\s*Correct name\s*</)
    expect(src).not.toMatch(/>\s*Correct name\s*</)
  })

  it('places the meeting name on the chip row', () => {
    const row = src.match(/<div\b[^>]*className="flex items-center gap-2"[^>]*>/)?.[0] ?? ''
    expect(row).toContain('aria-label="In this meeting"')
    expect(row).toContain('role="group"')
  })

  it('places the rename name on the input', () => {
    const input = src.match(/<input\b[^>]*>/)?.[0] ?? ''
    expect(input).toContain('aria-label="Correct name"')
  })

  it('keeps the confidence badge words in confidenceBadge', () => {
    expect(src).toContain("label: 'inferred'")
    expect(src).toContain("label: 'unsure'")
    expect(src).toContain('Also fix live transcription going forward')
    expect(src).toContain("'Save'")
    expect(src).toContain('Cancel')
  })
})

describe('Review name chip accessible names', () => {
  beforeEach(() => {
    host.reset()
    fixture.status = brainStatus
    fixture.extraction = extraction()
    fixture.read = brainRead
    vi.stubGlobal('window', {
      toto: {
        brainStatus: () => Promise.resolve(fixture.status),
        brainMeetingExtraction: () => Promise.resolve(fixture.extraction),
        brainRead: () => Promise.resolve(fixture.read),
        brainEntityRename: () => Promise.resolve({ ok: true })
      },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis)
    })
  })

  afterEach(() => {
    host.reset()
    vi.unstubAllGlobals()
  })

  it('names the row and the rename field in the rendered document', async () => {
    const tree = await renderStrip(FILE)
    expect(tree).not.toBeNull()
    clickChip(tree, 'Ada North')
    const document = documentOf(rerender() as ReactElement)
    const row = rowOf(document)
    const field = renameField(document)
    expect(row?.getAttribute('aria-label')).toBe('In this meeting')
    expect(row?.getAttribute('role')).toBe('group')
    expect(accessibleName(row)).toBe('In this meeting')
    expect(field?.getAttribute('aria-label')).toBe('Correct name')
    expect(accessibleName(field)).toBe('Correct name')
    const visible = document.textContent.replace(/\s+/g, ' ')
    expect(visible).not.toContain('In this meeting')
    expect(visible).not.toContain('Correct name')
  })

  it('keeps the rename name when the draft is empty or only whitespace', async () => {
    const tree = await renderStrip(FILE)
    clickChip(tree, 'Ada North')
    for (const draft of ['', '   ', '\n\t']) {
      setDraft(rerender(), draft)
      const document = documentOf(rerender() as ReactElement)
      const field = renameField(document)
      expect(field?.getAttribute('value')).toBe(draft)
      expect(field?.getAttribute('aria-label')).toBe('Correct name')
      expect(accessibleName(field)).toBe('Correct name')
      expect(accessibleName(rowOf(document))).toBe('In this meeting')
    }
  })

  it('keeps inferred and unsure badges, and leaves an extracted name plain', async () => {
    const document = documentOf((await renderStrip(FILE)) as ReactElement)
    expect(buttonNamed(document, 'Ada North')?.textContent).toContain('inferred')
    expect(buttonNamed(document, 'Quinn Fixture')?.textContent).toContain('unsure')
    expect(buttonNamed(document, 'Northwind Fixture')?.textContent).not.toMatch(/inferred|unsure/)
    expect(buttonNamed(document, 'Fixture Renewal')?.textContent).not.toMatch(/inferred|unsure/)
    expect(buttonNamed(document, 'Unmatched Person')?.textContent).not.toMatch(/inferred|unsure/)
  })

  it('keeps the forward checkbox, Save, and Cancel', async () => {
    const tree = await renderStrip(FILE)
    clickChip(tree, 'Ada North')
    const document = documentOf(rerender() as ReactElement)
    const box = document.querySelector('input[type="checkbox"]')
    expect(box?.getAttribute('type')).toBe('checkbox')
    expect(accessibleName(box)).toBe('Also fix live transcription going forward')
    expect(buttonNamed(document, 'Save')?.textContent).toContain('Save')
    expect(buttonNamed(document, 'Cancel')?.textContent).toContain('Cancel')
  })

  it('disables Save for an empty, whitespace, or unchanged name and enables a real correction', async () => {
    const tree = await renderStrip(FILE)
    clickChip(tree, 'Ada North')
    const saveDisabled = (draft: string): boolean => {
      setDraft(rerender(), draft)
      const document = documentOf(rerender() as ReactElement)
      return buttonNamed(document, 'Save')?.getAttribute('disabled') !== null
    }
    expect(saveDisabled('')).toBe(true)
    expect(saveDisabled('   ')).toBe(true)
    expect(saveDisabled('Ada North')).toBe(true)
    expect(saveDisabled('  Ada North  ')).toBe(true)
    expect(saveDisabled('Ada North Fixture')).toBe(false)
  })

  it('does not open a rename field for a chip with nothing to rename', async () => {
    const tree = await renderStrip(FILE)
    clickChip(tree, 'Unmatched Person')
    const document = documentOf(rerender() as ReactElement)
    expect(renameField(document)).toBeNull()
    expect(buttonNamed(document, 'Unmatched Person')).toBeDefined()
  })

  it('prints neither label when the meeting file is missing', () => {
    host.begin()
    expect(ReviewEntityStrip({ file: null })).toBeNull()
  })

  it('prints neither label when the brain is off', async () => {
    fixture.status = null
    expect(await renderStrip(FILE)).toBeNull()
  })

  it('prints neither label when the meeting has no extraction', async () => {
    fixture.extraction = null
    expect(await renderStrip(FILE)).toBeNull()
  })
})
