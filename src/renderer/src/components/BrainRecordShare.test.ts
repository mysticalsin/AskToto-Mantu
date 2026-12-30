/** The record page previews a company share, shows that line, then sends share. */
import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PersonEntitySchema } from '@shared/brain'
import type { BrainStructureRequest, BrainStructureView } from '@shared/brain-structure'
import { BrainRecordShare, SharePreviewText } from './BrainRecordShare'
import { resetShareFlights } from './record-share'
import {
  PREVIEW_LINE,
  brain,
  button,
  installDocument,
  pageElement,
  view,
  type MiniNode
} from '../test-helpers/brain-record-share-dom'

const PREVIEW_TIMEOUT = 'The preview took too long. Nothing was shared.'
const SHARE_TIMEOUT = 'Share timed out. Nothing else was sent.'

describe('SharePreviewText', () => {
  it('escapes a preview line instead of parsing it as markup', () => {
    const html = renderToStaticMarkup(createElement(SharePreviewText, { line: '<img src=x onerror=alert(1)>' }))
    expect(html).toContain('&lt;img')
    expect(html).not.toContain('<img')
    expect(html).toContain('role="status"')
    expect(html).not.toContain('animate-')
  })
})

describe('BrainRecordPage company share', () => {
  let root: Root | null = null
  let host: MiniNode | null = null
  const calls: BrainStructureRequest[] = []
  let brainStructure: (request: BrainStructureRequest) => Promise<unknown> = async () => view()

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    host = null
    calls.length = 0
    brainStructure = async () => view()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    resetShareFlights()
  })

  async function mount(element: ReactElement): Promise<void> {
    if (root) act(() => root?.unmount())
    root = null
    const doc = installDocument()
    const toto = {
      brainStructure: (request: BrainStructureRequest) => {
        calls.push(request)
        return brainStructure(request)
      }
    }
    Object.assign(globalThis.window as object, { toto })
    host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as HTMLElement)
    await act(async () => {
      root?.render(element)
    })
  }

  function click(label: string): void {
    const node = host ? button(host, label) : null
    expect(node, label).not.toBeNull()
    node?.click()
  }

  it('shows Share on the record and not the confirm button', () => {
    const html = renderToStaticMarkup(pageElement({ kind: 'person', id: 'ada-quarry' }))
    expect(html).toContain('>Share</span>')
    expect(html).not.toContain('Share this page')
    const gone = renderToStaticMarkup(pageElement({ kind: 'person', id: 'missing' }, brain(false)))
    expect(gone).toContain('This record no longer exists')
    expect(gone).not.toContain('>Share</span>')
  })

  it('sends share-preview, shows that line, and only then sends share', async () => {
    await mount(pageElement({ kind: 'person', id: 'ada-quarry' }))
    expect(host?.textContent).not.toContain('Share this page')
    await act(async () => {
      click('Share')
    })
    expect(calls).toEqual([{ op: 'share-preview', path: 'people/ada-quarry.md' }])
    expect(host?.querySelector('[role="status"]')?.textContent).toBe(PREVIEW_LINE)
    expect(host?.textContent).toContain('Harbor lead')
    await act(async () => {
      click('Share this page')
    })
    expect(calls).toEqual([
      { op: 'share-preview', path: 'people/ada-quarry.md' },
      { op: 'share', path: 'people/ada-quarry.md' }
    ])
    expect(host?.textContent).toContain('Shared.')
    expect(host?.textContent).not.toContain('Harbor lead')
  })

  it('previews an account and a deal on their own foundation paths', async () => {
    await mount(pageElement({ kind: 'account', id: 'acme-corp' }))
    await act(async () => {
      click('Share')
    })
    expect(calls).toEqual([{ op: 'share-preview', path: 'organizations/acme-corp.md' }])
    calls.length = 0
    await mount(pageElement({ kind: 'deal', id: 'latam-sap' }))
    await act(async () => {
      click('Share')
    })
    expect(calls).toEqual([{ op: 'share-preview', path: 'projects/latam-sap.md' }])
  })

  it('does not send share when the preview is refused, and hides the refusal line', async () => {
    brainStructure = async () => view({ ok: false, error: 'refused', line: 'SECRET BODY' })
    await mount(pageElement({ kind: 'person', id: 'ada-quarry' }))
    await act(async () => {
      click('Share')
    })
    expect(calls.map((call) => call.op)).toEqual(['share-preview'])
    expect(host?.textContent).toContain('This page cannot be shared.')
    expect(host?.textContent).not.toContain('SECRET BODY')
    expect(button(host as MiniNode, 'Share this page')).toBeNull()
  })

  it('names an invalid page, a signed-out session, and an unavailable brain', async () => {
    for (const [error, copy] of [
      [
        'invalid',
        'There is no page for this record yet. While Publish meeting intelligence is on, Reorganize in Settings, Intelligence writes it.'
      ],
      ['signed-out', 'Sign in to share a page.'],
      ['unavailable', 'Sharing is not set up on this computer.']
    ] as const) {
      calls.length = 0
      brainStructure = async () => view({ ok: false, error, line: '' })
      await mount(pageElement({ kind: 'person', id: 'ada-quarry' }))
      await act(async () => {
        click('Share')
      })
      expect(host?.textContent).toContain(copy)
      expect(calls.map((call) => call.op)).toEqual(['share-preview'])
    }
  })

  it('does not send share for an empty, unsafe, or oversized preview', async () => {
    for (const line of ['', '  \n  ', `Ada\u0000Quarry`, 'x'.repeat(401)]) {
      calls.length = 0
      brainStructure = async () => view({ line })
      await mount(pageElement({ kind: 'person', id: 'ada-quarry' }))
      await act(async () => {
        click('Share')
      })
      expect(calls.map((call) => call.op)).toEqual(['share-preview'])
      expect(button(host as MiniNode, 'Share this page')).toBeNull()
    }
    expect(host?.textContent).toContain('Share is not available.')
  })

  it('shows a 400 character preview and waits for confirm', async () => {
    const line = 'A'.repeat(400)
    brainStructure = async () => view({ line })
    await mount(pageElement({ kind: 'person', id: 'ada-quarry' }))
    await act(async () => {
      click('Share')
    })
    expect(host?.querySelector('[role="status"]')?.textContent).toBe(line)
    expect(calls).toEqual([{ op: 'share-preview', path: 'people/ada-quarry.md' }])
  })

  it('does not send share when the preview payload is malformed or throws', async () => {
    for (const raw of [null, undefined, 'ok', { ok: true }, { ok: true, line: 3 }]) {
      calls.length = 0
      brainStructure = async () => raw
      await mount(pageElement({ kind: 'person', id: 'ada-quarry' }))
      await act(async () => {
        click('Share')
      })
      expect(calls.map((call) => call.op)).toEqual(['share-preview'])
      expect(host?.textContent).toContain('Share is not available.')
    }
    calls.length = 0
    brainStructure = async () => {
      throw new Error('ECONNRESET people/ada-quarry.md SECRET BODY')
    }
    await mount(pageElement({ kind: 'person', id: 'ada-quarry' }))
    await act(async () => {
      click('Share')
    })
    expect(host?.textContent).toContain('Could not share this page.')
    expect(host?.textContent).not.toContain('SECRET BODY')
    expect(host?.textContent).not.toContain('ECONNRESET')
    expect(calls.map((call) => call.op)).toEqual(['share-preview'])
  })

  it('keeps the preview on screen when share is refused', async () => {
    brainStructure = async (request) =>
      request.op === 'share' ? view({ ok: false, error: 'refused', line: 'SECRET BODY' }) : view()
    await mount(pageElement({ kind: 'person', id: 'ada-quarry' }))
    await act(async () => {
      click('Share')
    })
    await act(async () => {
      click('Share this page')
    })
    expect(calls.map((call) => call.op)).toEqual(['share-preview', 'share'])
    expect(host?.textContent).toContain('Harbor lead')
    expect(host?.textContent).toContain('The page was not shared.')
    expect(host?.textContent).not.toContain('Shared.')
    expect(host?.textContent).not.toContain('SECRET BODY')
    expect(button(host as MiniNode, 'Share this page')?.disabled).toBe(false)
    await act(async () => {
      click('Share this page')
    })
    expect(calls.filter((call) => call.op === 'share')).toHaveLength(2)
  })

  it('sends share once when confirm is clicked twice', async () => {
    let release: (value: BrainStructureView) => void = () => undefined
    brainStructure = (request) => {
      if (request.op === 'share-preview') return Promise.resolve(view())
      return new Promise((resolve) => {
        release = resolve
      })
    }
    await mount(pageElement({ kind: 'person', id: 'ada-quarry' }))
    await act(async () => {
      click('Share')
    })
    await act(async () => {
      click('Share this page')
      click('Share this page')
    })
    expect(calls.filter((call) => call.op === 'share')).toHaveLength(1)
    await act(async () => {
      release(view({ line: '' }))
    })
    expect(host?.textContent).toContain('Shared.')
  })

  it('drops a preview that resolves after Cancel and does not send share', async () => {
    let release: (value: BrainStructureView) => void = () => undefined
    brainStructure = () =>
      new Promise((resolve) => {
        release = resolve
      })
    await mount(pageElement({ kind: 'person', id: 'ada-quarry' }))
    await act(async () => {
      click('Share')
    })
    await act(async () => {
      click('Cancel')
    })
    await act(async () => {
      release(view())
      await Promise.resolve()
    })
    expect(calls.map((call) => call.op)).toEqual(['share-preview'])
    expect(host?.textContent).not.toContain('Harbor lead')
    expect(button(host as MiniNode, 'Share this page')).toBeNull()
  })

  it('Escape cancels a visible preview without sending share', async () => {
    await mount(pageElement({ kind: 'person', id: 'ada-quarry' }))
    await act(async () => {
      click('Share')
    })
    await act(async () => {
      button(host as MiniNode, 'Share this page')?.press('Escape')
    })
    expect(calls.map((call) => call.op)).toEqual(['share-preview'])
    expect(host?.textContent).not.toContain('Harbor lead')
    expect(button(host as MiniNode, 'Share')).not.toBeNull()
  })

  it('ignores a late preview after the preview timeout', async () => {
    vi.useFakeTimers()
    let release: ((value: BrainStructureView) => void) | null = null
    brainStructure = () =>
      new Promise((resolve) => {
        release = resolve
      })
    await mount(pageElement({ kind: 'person', id: 'ada-quarry' }))
    await act(async () => {
      click('Share')
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(14_999)
    })
    expect(host?.textContent).not.toContain(PREVIEW_TIMEOUT)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(host?.textContent).toContain(PREVIEW_TIMEOUT)
    await act(async () => {
      release?.(view())
      await Promise.resolve()
    })
    expect(host?.textContent).not.toContain('Harbor lead')
    expect(calls.map((call) => call.op)).toEqual(['share-preview'])
    expect(button(host as MiniNode, 'Share this page')).toBeNull()
  })

  it('a share that lands after the timeout is still one send', async () => {
    vi.useFakeTimers()
    let release: (value: BrainStructureView) => void = () => undefined
    brainStructure = (request) => {
      if (request.op === 'share-preview') return Promise.resolve(view())
      return new Promise((resolve) => {
        release = resolve
      })
    }
    await mount(pageElement({ kind: 'person', id: 'ada-quarry' }))
    await act(async () => {
      click('Share')
    })
    await act(async () => {
      click('Share this page')
      await vi.advanceTimersByTimeAsync(15_000)
    })
    expect(host?.textContent).toContain(SHARE_TIMEOUT)
    await act(async () => {
      release(view({ line: 'SECRET BODY' }))
      await Promise.resolve()
    })
    expect(host?.textContent).toContain('Shared.')
    expect(host?.textContent).not.toContain('SECRET BODY')
    expect(host?.textContent).not.toContain('Harbor lead')
    expect(calls.filter((call) => call.op === 'share')).toHaveLength(1)
  })

  it('does not send a second share when the share call times out', async () => {
    vi.useFakeTimers()
    brainStructure = (request) =>
      request.op === 'share-preview' ? Promise.resolve(view()) : new Promise(() => undefined)
    await mount(pageElement({ kind: 'person', id: 'ada-quarry' }))
    await act(async () => {
      click('Share')
    })
    await act(async () => {
      click('Share this page')
      await vi.advanceTimersByTimeAsync(15_000)
    })
    expect(host?.textContent).toContain(SHARE_TIMEOUT)
    expect(host?.querySelector('[role="alert"]')?.textContent).toBe(SHARE_TIMEOUT)
    expect(button(host as MiniNode, 'Share this page')?.disabled).toBe(true)
    expect(button(host as MiniNode, 'Cancel')?.disabled).toBe(false)
    await act(async () => {
      click('Share this page')
    })
    expect(calls.map((call) => call.op)).toEqual(['share-preview', 'share'])
    expect(host?.textContent).toContain('Harbor lead')
    expect(host?.textContent).not.toContain('Shared.')
  })

  it('clears the preview timer on unmount', async () => {
    vi.useFakeTimers()
    brainStructure = () => new Promise(() => undefined)
    await mount(pageElement({ kind: 'person', id: 'ada-quarry' }))
    await act(async () => {
      click('Share')
    })
    const armed = vi.getTimerCount()
    expect(armed).toBeGreaterThan(0)
    await act(async () => root?.unmount())
    root = null
    expect(vi.getTimerCount()).toBeLessThan(armed)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000)
    })
    expect(host?.textContent ?? '').not.toContain(PREVIEW_TIMEOUT)
  })

  it('does not call share for a record id the path check rejects', async () => {
    const data = brain(false)
    data.people = [PersonEntitySchema.parse({ id: 'con', name: 'Con' })]
    await mount(pageElement({ kind: 'person', id: 'con' }, data))
    expect(host?.textContent).toContain('This record cannot be shared.')
    expect(button(host as MiniNode, 'Share')).toBeNull()
    expect(calls).toEqual([])
  })

  it('does not call share when the bridge is missing', async () => {
    const doc = installDocument()
    Object.assign(globalThis.window as object, { toto: {} })
    host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as HTMLElement)
    await act(async () => {
      root?.render(createElement(BrainRecordShare, { kind: 'person', id: 'ada-quarry' }))
    })
    await act(async () => {
      click('Share')
    })
    expect(host.textContent).toContain('Share is not available.')
    expect(calls).toEqual([])
  })

  it('ignores a preview that resolves after the record id changes', async () => {
    let release: (value: BrainStructureView) => void = () => undefined
    brainStructure = () =>
      new Promise((resolve) => {
        release = resolve
      })
    await mount(createElement(BrainRecordShare, { kind: 'person', id: 'ada-quarry' }))
    await act(async () => {
      click('Share')
    })
    await act(async () => {
      root?.render(createElement(BrainRecordShare, { kind: 'person', id: 'bea-shore' }))
    })
    await act(async () => {
      release(view())
      await Promise.resolve()
    })
    expect(calls).toEqual([{ op: 'share-preview', path: 'people/ada-quarry.md' }])
    expect(host?.textContent).not.toContain('Harbor lead')
    expect(button(host as MiniNode, 'Share this page')).toBeNull()
  })

  it('keeps the preview when share throws and does not echo the error', async () => {
    brainStructure = (request) => {
      if (request.op === 'share') throw new Error('ECONNRESET SECRET BODY')
      return Promise.resolve(view())
    }
    await mount(pageElement({ kind: 'person', id: 'ada-quarry' }))
    await act(async () => {
      click('Share')
    })
    await act(async () => {
      click('Share this page')
    })
    expect(host?.textContent).toContain('Harbor lead')
    expect(host?.textContent).toContain('Could not share this page.')
    expect(host?.textContent).not.toContain('SECRET BODY')
    expect(host?.textContent).not.toContain('ECONNRESET')
    expect(button(host as MiniNode, 'Share this page')?.disabled).toBe(false)
  })

  it('does not let a stale preview clear a newer preview timer', async () => {
    vi.useFakeTimers()
    const pending: Array<(value: BrainStructureView) => void> = []
    brainStructure = () =>
      new Promise((resolve) => {
        pending.push(resolve)
      })
    await mount(pageElement({ kind: 'person', id: 'ada-quarry' }))
    await act(async () => {
      click('Share')
    })
    await act(async () => {
      click('Cancel')
    })
    await act(async () => {
      click('Share')
    })
    await act(async () => {
      pending[0]?.(view())
      await Promise.resolve()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000)
    })
    expect(host?.textContent).toContain(PREVIEW_TIMEOUT)
    expect(host?.textContent).not.toContain('Harbor lead')
    expect(button(host as MiniNode, 'Share this page')).toBeNull()
  })

  it('does not send another share when Cancel dismisses a timed-out share', async () => {
    vi.useFakeTimers()
    let releaseShare: (value: BrainStructureView) => void = () => undefined
    brainStructure = (request) => {
      if (request.op === 'share-preview') return Promise.resolve(view())
      return new Promise((resolve) => {
        releaseShare = resolve
      })
    }
    await mount(pageElement({ kind: 'person', id: 'ada-quarry' }))
    await act(async () => {
      click('Share')
    })
    await act(async () => {
      click('Share this page')
      await vi.advanceTimersByTimeAsync(15_000)
    })
    await act(async () => {
      click('Cancel')
    })
    expect(host?.textContent).toContain('Sharing is still finishing.')
    expect(host?.textContent).not.toContain('Harbor lead')
    expect(button(host as MiniNode, 'Share')).toBeNull()
    expect(button(host as MiniNode, 'Share this page')).toBeNull()
    expect(calls.map((call) => call.op)).toEqual(['share-preview', 'share'])
    await act(async () => {
      releaseShare(view({ line: 'SECRET BODY' }))
      await Promise.resolve()
    })
    expect(host?.textContent).toContain('Shared.')
    expect(host?.textContent).not.toContain('SECRET BODY')
    expect(host?.textContent).not.toContain('Harbor lead')
    expect(calls.filter((call) => call.op === 'share')).toHaveLength(1)
  })

  it('drops a share that resolves after the record id changes', async () => {
    let releaseShare: (value: BrainStructureView) => void = () => undefined
    brainStructure = (request) => {
      if (request.op === 'share-preview') return Promise.resolve(view())
      return new Promise((resolve) => {
        releaseShare = resolve
      })
    }
    await mount(createElement(BrainRecordShare, { kind: 'person', id: 'ada-quarry' }))
    await act(async () => {
      click('Share')
    })
    await act(async () => {
      click('Share this page')
    })
    await act(async () => {
      root?.render(createElement(BrainRecordShare, { kind: 'person', id: 'bea-shore' }))
    })
    await act(async () => {
      releaseShare(view({ line: 'SECRET BODY' }))
      await Promise.resolve()
    })
    expect(calls.filter((call) => call.op === 'share')).toEqual([{ op: 'share', path: 'people/ada-quarry.md' }])
    expect(host?.textContent).not.toContain('Shared.')
    expect(host?.textContent).not.toContain('Harbor lead')
    expect(host?.textContent).not.toContain('SECRET BODY')
  })

  it('retries only after Escape dismisses a timed-out share and that send fails', async () => {
    vi.useFakeTimers()
    let releaseShare: (value: BrainStructureView) => void = () => undefined
    brainStructure = (request) => {
      if (request.op === 'share-preview') return Promise.resolve(view())
      return new Promise((resolve) => {
        releaseShare = resolve
      })
    }
    await mount(pageElement({ kind: 'person', id: 'ada-quarry' }))
    await act(async () => {
      click('Share')
    })
    await act(async () => {
      click('Share this page')
      await vi.advanceTimersByTimeAsync(15_000)
    })
    await act(async () => {
      button(host as MiniNode, 'Cancel')?.press('Escape')
    })
    expect(host?.textContent).toContain('Sharing is still finishing.')
    expect(calls.filter((call) => call.op === 'share')).toHaveLength(1)
    await act(async () => {
      releaseShare(view({ ok: false, error: 'refused', line: 'SECRET BODY' }))
      await Promise.resolve()
    })
    expect(host?.textContent).toContain('The page was not shared.')
    expect(host?.textContent).toContain('Harbor lead')
    expect(host?.textContent).not.toContain('SECRET BODY')
    expect(button(host as MiniNode, 'Share this page')?.disabled).toBe(false)
    await act(async () => {
      click('Share this page')
    })
    expect(calls.filter((call) => call.op === 'share')).toHaveLength(2)
  })

  it('shows a Windows preview and waits for confirm', async () => {
    const line = 'Ada Quarry\r\nHarbor lead'
    brainStructure = async () => view({ line })
    await mount(pageElement({ kind: 'person', id: 'ada-quarry' }))
    await act(async () => {
      click('Share')
    })
    expect(host?.querySelector('[role="status"]')?.textContent).toBe(line)
    expect(button(host as MiniNode, 'Share this page')).not.toBeNull()
    expect(calls).toEqual([{ op: 'share-preview', path: 'people/ada-quarry.md' }])
  })

  it('does not confirm a preview that can spoof direction', async () => {
    brainStructure = async () => view({ line: 'Ada\u202EHarbor' })
    await mount(createElement(BrainRecordShare, { kind: 'person', id: 'ada-quarry' }))
    await act(async () => {
      click('Share')
    })
    expect(button(host as MiniNode, 'Share this page')).toBeNull()
    expect(host?.textContent).not.toContain('Harbor')
    expect(host?.textContent).not.toContain('\u202E')
    expect(host?.textContent).toContain('Share is not available.')
    expect(calls.map((call) => call.op)).toEqual(['share-preview'])
  })

  it('moves focus to Share this page when the preview appears', async () => {
    await mount(pageElement({ kind: 'person', id: 'ada-quarry' }))
    await act(async () => {
      click('Share')
    })
    const confirm = button(host as MiniNode, 'Share this page')
    expect(confirm).not.toBeNull()
    expect(host?.ownerDocument.activeElement).toBe(confirm)
  })

  it('does not send a second share when the record control remounts during a share', async () => {
    let releaseShare: (value: BrainStructureView) => void = () => undefined
    brainStructure = (request) => {
      if (request.op === 'share-preview') return Promise.resolve(view())
      return new Promise((resolve) => {
        releaseShare = resolve
      })
    }
    const element = createElement(BrainRecordShare, { kind: 'person', id: 'ada-quarry' })
    await mount(element)
    await act(async () => {
      click('Share')
    })
    await act(async () => {
      click('Share this page')
    })
    await mount(element)
    expect(host?.textContent).toContain('Sharing is still finishing.')
    expect(button(host as MiniNode, 'Share')).toBeNull()
    expect(calls.map((call) => call.op)).toEqual(['share-preview', 'share'])
    await act(async () => {
      releaseShare(view({ line: 'SECRET BODY' }))
      await Promise.resolve()
    })
    expect(host?.textContent).toContain('Shared.')
    expect(host?.textContent).not.toContain('SECRET BODY')
    expect(calls.filter((call) => call.op === 'share')).toHaveLength(1)
  })

  it('still previews a different record while one share is in flight', async () => {
    brainStructure = (request) =>
      request.op === 'share-preview' ? Promise.resolve(view()) : new Promise(() => undefined)
    await mount(createElement(BrainRecordShare, { kind: 'person', id: 'ada-quarry' }))
    await act(async () => {
      click('Share')
    })
    await act(async () => {
      click('Share this page')
    })
    await mount(createElement(BrainRecordShare, { kind: 'account', id: 'acme-corp' }))
    await act(async () => {
      click('Share')
    })
    expect(calls.map((call) => call.op)).toEqual(['share-preview', 'share', 'share-preview'])
    expect(calls[2]).toEqual({ op: 'share-preview', path: 'organizations/acme-corp.md' })
  })
})
