import { describe, expect, it } from 'vitest'
import {
  centeredTopRect,
  displayOptions,
  findPreferred,
  prefFromDisplay,
  resolveDisplay,
  type DisplayLike
} from './display-target'
import { showOnDisplaySchema } from './display-target-schema'

const rect = (x: number, y: number, width: number, height: number) => ({ x, y, width, height })
const d = (id: number, label: string, b: ReturnType<typeof rect>): DisplayLike => ({ id, label, bounds: b, workArea: b })
const builtIn = d(1, 'Built-in Retina Display', rect(0, 0, 1800, 1169))
const top = d(2, 'LEN S24e-03', rect(-70, -1080, 1920, 1080))
const fold = d(3, 'Fold', rect(1850, 0, 1920, 1080))
const all = [builtIn, top, fold]

describe('Show Métis on: choosing the display', () => {
  it('defaults to the pointer display', () => {
    expect(resolveDisplay(all, null, top)).toEqual({ display: top, source: 'pointer' })
  })
  it('uses the chosen display wherever the pointer is', () => {
    expect(resolveDisplay(all, prefFromDisplay(fold), builtIn)).toEqual({ display: fold, source: 'chosen' })
    expect(resolveDisplay(all, prefFromDisplay(top), fold).display).toBe(top)
  })
  it('falls back to the pointer display when the chosen one is gone', () => {
    const left = all.filter((x) => x !== fold)
    expect(resolveDisplay(left, prefFromDisplay(fold), builtIn)).toEqual({ display: builtIn, source: 'fallback' })
  })
  it('finds the same monitor by label and size when its id changed', () => {
    const pref = prefFromDisplay(fold)
    const replugged = d(99, 'Fold', rect(1850, 0, 1920, 1080))
    expect(findPreferred([builtIn, top, replugged], pref)).toBe(replugged)
    // moved in the arrangement: still the one Fold of that size
    expect(findPreferred([builtIn, top, d(98, 'Fold', rect(-1920, 0, 1920, 1080))], pref)?.id).toBe(98)
  })
  it('does not mistake another monitor that took the id', () => {
    expect(findPreferred([builtIn, top, d(3, 'Other', rect(1850, 0, 1920, 1080))], prefFromDisplay(fold))).toBeNull()
  })
  it('tells two identical monitors apart by place, and refuses to guess when they moved', () => {
    const a = d(10, 'Same', rect(0, 0, 1920, 1080))
    const b = d(11, 'Same', rect(1920, 0, 1920, 1080))
    expect(findPreferred([a, b], { id: 77, label: 'Same', x: 1920, y: 0, width: 1920, height: 1080 })).toBe(b)
    expect(findPreferred([a, b], { id: 77, label: 'Same', x: 5000, y: 0, width: 1920, height: 1080 })).toBeNull()
  })
})

describe('the picker', () => {
  it('lists all three displays by name, left to right then top to bottom', () => {
    const names = displayOptions(all).map((o) => `${o.name} ${o.detail}`)
    expect(names).toEqual(['LEN S24e-03 1920 x 1080', 'Built-in Retina Display 1800 x 1169', 'Fold 1920 x 1080'])
  })
  it('names an unlabelled display and numbers repeats', () => {
    const names = displayOptions([d(1, '', rect(0, 0, 10, 10)), d(2, 'Same', rect(10, 0, 10, 10)), d(3, 'Same', rect(20, 0, 10, 10))]).map((o) => o.name)
    expect(names).toEqual(['Display 1', 'Same (1)', 'Same (2)'])
  })
  it('stores only an opaque id, the label and the size', () => {
    const parsed = showOnDisplaySchema.parse(prefFromDisplay(fold))
    expect(Object.keys(parsed ?? {}).sort()).toEqual(['height', 'id', 'label', 'width', 'x', 'y'])
    expect(showOnDisplaySchema.parse(undefined)).toBeNull()
    expect(showOnDisplaySchema.safeParse({ id: 'x' }).success).toBe(false)
  })
})

describe('centeredTopRect', () => {
  it('centres at the top of a work area with a negative origin', () => {
    expect(centeredTopRect({ x: -70, y: -1055, width: 1920, height: 1055 }, { width: 880, height: 120 }, 8)).toEqual({
      x: 450,
      y: -1047,
      width: 880,
      height: 120
    })
  })
  it('never exceeds the area', () => {
    expect(centeredTopRect({ x: 0, y: 0, width: 600, height: 300 }, { width: 880, height: 900 }).width).toBe(600)
  })
})
