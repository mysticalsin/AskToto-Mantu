import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../test-helpers/module-source'
import { airTransition, bindAirClickThrough, isOverlayAir } from './air-click-through'

describe('isOverlayAir', () => {
  const root = { id: 'overlay-root' }
  const html = { id: 'html' }
  const body = { id: 'body' }
  const mount = { id: 'root' }
  const page = [html, body, mount]

  it('is true for the overlay root, html, body and #root, and false inside the widget', () => {
    for (const target of [root, html, body, mount]) expect(isOverlayAir(target, root, page)).toBe(true)
    expect(isOverlayAir({ id: 'toolbar-button' }, root, page)).toBe(false)
    expect(isOverlayAir({ id: 'glass-bar' }, root, page)).toBe(false)
    expect(isOverlayAir({ id: 'root' }, root, page)).toBe(false)
  })

  it('is false with no target or no root yet', () => {
    expect(isOverlayAir(null, root, page)).toBe(false)
    expect(isOverlayAir(undefined, null, page)).toBe(false)
    expect(isOverlayAir({ id: 'x' }, null, page)).toBe(false)
  })
})

describe('airTransition', () => {
  const root = { id: 'overlay-root' }
  const page = [{ id: 'html' }, { id: 'body' }, { id: 'root' }]
  const overAir = { windows: true, buttons: 0, target: root, root, page, reported: false }

  it('reports a Windows air or widget change only when no button is held', () => {
    expect(airTransition(overAir)).toBe(true)
    expect(airTransition({ ...overAir, reported: true })).toBeNull()
    expect(airTransition({ ...overAir, buttons: 1 })).toBeNull()
    expect(airTransition({ ...overAir, buttons: 1, reported: true })).toBe(false)
    expect(airTransition({ ...overAir, target: { id: 'widget' }, reported: true })).toBe(false)
    expect(airTransition({ ...overAir, windows: false })).toBeNull()
    expect(airTransition({ ...overAir, buttons: Number.NaN })).toBeNull()
  })
})

describe('bindAirClickThrough', () => {
  type MoveListener = (event?: { buttons: number; target: unknown }) => void

  function documentStub() {
    const root = { id: 'overlay-root' }
    const html = { id: 'html' }
    const body = { id: 'body' }
    const mount = { id: 'root' }
    const listeners = new Map<string, Set<MoveListener>>()
    let options: { passive?: boolean } | undefined
    const doc = {
      documentElement: html,
      body,
      getElementById: (id: string) => (id === 'root' ? mount : null),
      addEventListener: (type: string, fn: MoveListener, next?: { passive?: boolean }) => {
        if (type === 'mousemove') options = next
        const set = listeners.get(type) ?? new Set<MoveListener>()
        set.add(fn)
        listeners.set(type, set)
      },
      removeEventListener: (type: string, fn: MoveListener) => {
        listeners.get(type)?.delete(fn)
      }
    }
    const emit = (type: string, event?: { buttons: number; target: unknown }): void => {
      for (const fn of [...(listeners.get(type) ?? [])]) fn(event)
    }
    return {
      doc,
      root,
      html,
      body,
      mount,
      fire: (event: { buttons: number; target: unknown }) => emit('mousemove', event),
      leave: () => emit('mouseleave'),
      options: () => options,
      listening: () => (listeners.get('mousemove')?.size ?? 0) > 0,
      leaveListening: () => (listeners.get('mouseleave')?.size ?? 0) > 0
    }
  }

  function viewStub() {
    const listeners = new Map<string, Set<() => void>>()
    return {
      addEventListener(type: string, fn: () => void) {
        const set = listeners.get(type) ?? new Set<() => void>()
        set.add(fn)
        listeners.set(type, set)
      },
      removeEventListener(type: string, fn: () => void) {
        listeners.get(type)?.delete(fn)
      },
      blur() {
        for (const fn of [...(listeners.get('blur') ?? [])]) fn()
      },
      listening: () => (listeners.get('blur')?.size ?? 0) > 0
    }
  }

  it('reports air and widget transitions on Windows, and a held button does not start a pass-through', () => {
    const { doc, root, html, body, mount, fire, options, listening } = documentStub()
    const reports: boolean[] = []
    const stop = bindAirClickThrough(doc, (air) => reports.push(air), () => root, true)
    expect(options()).toEqual({ passive: true })
    fire({ buttons: 0, target: root })
    fire({ buttons: 0, target: html })
    fire({ buttons: 0, target: body })
    fire({ buttons: 0, target: mount })
    expect(reports).toEqual([true])
    fire({ buttons: 1, target: root })
    fire({ buttons: 0, target: { id: 'widget' } })
    expect(reports).toEqual([true, false])
    fire({ buttons: 1, target: root })
    expect(reports).toEqual([true, false])
    fire({ buttons: 0, target: root })
    expect(reports).toEqual([true, false, true])
    stop()
    expect(listening()).toBe(false)
    expect(reports).toEqual([true, false, true, false])
  })

  it('sends false on cleanup after an air report, and does nothing off Windows', () => {
    const air = documentStub()
    const reports: boolean[] = []
    const stop = bindAirClickThrough(air.doc, (next) => reports.push(next), () => air.root, true)
    air.fire({ buttons: 0, target: air.root })
    stop()
    expect(reports).toEqual([true, false])

    const quiet = documentStub()
    const other: boolean[] = []
    const end = bindAirClickThrough(quiet.doc, (next) => other.push(next), () => quiet.root, false)
    expect(quiet.listening()).toBe(false)
    end()
    expect(other).toEqual([])
  })

  it('sends air false on document mouseleave and window blur, and only when that changes', () => {
    const page = documentStub()
    const view = viewStub()
    const reports: boolean[] = []
    const stop = bindAirClickThrough(page.doc, (air) => reports.push(air), () => page.root, true, view)
    expect(view.listening()).toBe(true)
    expect(page.leaveListening()).toBe(true)
    page.fire({ buttons: 0, target: page.root })
    page.leave()
    expect(reports).toEqual([true, false])
    page.leave()
    view.blur()
    expect(reports).toEqual([true, false])
    page.fire({ buttons: 0, target: page.root })
    view.blur()
    expect(reports).toEqual([true, false, true, false])
    page.fire({ buttons: 0, target: page.root })
    page.leave()
    expect(reports).toEqual([true, false, true, false, true, false])
    stop()
    expect(view.listening()).toBe(false)
    expect(page.leaveListening()).toBe(false)
    expect(page.listening()).toBe(false)
    const afterStop = reports.length
    page.leave()
    view.blur()
    page.fire({ buttons: 0, target: page.root })
    expect(reports).toHaveLength(afterStop)

    const quiet = documentStub()
    const quietView = viewStub()
    const untouched: boolean[] = []
    bindAirClickThrough(quiet.doc, (air) => untouched.push(air), () => quiet.root, false, quietView)
    quiet.leave()
    quietView.blur()
    expect(quietView.listening()).toBe(false)
    expect(quiet.leaveListening()).toBe(false)
    expect(untouched).toEqual([])
  })

  it('keeps listening when a report throws or its promise rejects', async () => {
    const { doc, root, fire } = documentStub()
    const reports: boolean[] = []
    bindAirClickThrough(
      doc,
      (air) => {
        reports.push(air)
        if (air) return Promise.reject(new Error('refused'))
        throw new Error('sync')
      },
      () => root,
      true
    )
    fire({ buttons: 0, target: root })
    fire({ buttons: 0, target: { id: 'widget' } })
    await Promise.resolve()
    expect(reports).toEqual([true, false])
  })
})

describe('the overlay root subscribes on Windows only', () => {
  it('App calls the hook with the overlay root ref, and the hook follows the Windows check', () => {
    const app = readModuleSource(__dirname, '../App').text
    const source = readModuleSource(__dirname, './air-click-through').text
    const preload = readModuleSource(__dirname, '../../../preload/index').text
    expect(app).toContain('useAirClickThrough(rootElementRef)')
    expect(source).toMatch(/bindAirClickThrough\([\s\S]*isWindows, window\)/)
    expect(preload).toContain('setOverlayAirClickThrough')
    expect(preload).toContain('IPC.windowAirClickThrough')
  })
})
