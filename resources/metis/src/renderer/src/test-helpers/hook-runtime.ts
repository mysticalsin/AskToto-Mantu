/**
 * A tiny React hook runtime for renderer tests that run in a node environment (no DOM, no test renderer).
 *
 * Unlike a static render, it runs effects (and their cleanups), re-renders after a state change, and keeps refs,
 * memos and callbacks between renders, so a test can start an async flow, cancel it, and then land the late result
 * the way a real window would. Child components are not expanded: the returned element tree is searched for the
 * handlers a user would reach, and a function-component element's own props are used as its interface.
 *
 * Install it with `vi.mock('react', async (original) => (await import('<path>/hook-runtime')).installHookRuntime(
 * await original<typeof import('react')>()))`. This file must not import 'react' at runtime (that import would be
 * the mock being built).
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Props = Record<string, any>
export interface El {
  type: unknown
  props: Props
}

interface Instance {
  slots: Any[]
  cursor: number
  scheduled: boolean
  unmounted: boolean
  pending: Array<() => void>
  schedule: () => void
}

let active: Instance | null = null
let idCounter = 0
const contextValues = new Map<unknown, unknown>()

function current(): Instance {
  if (!active) throw new Error('hook-runtime: a hook was called outside a render')
  return active
}

function slot<T>(init: () => T): T {
  const inst = current()
  const index = inst.cursor++
  if (!(index in inst.slots)) inst.slots[index] = init()
  return inst.slots[index] as T
}

const depsChanged = (a: unknown[] | undefined, b: unknown[] | undefined): boolean =>
  !a || !b || a.length !== b.length || a.some((v, i) => !Object.is(v, b[i]))

function effectHook(effect: () => void | (() => void), deps?: unknown[]): void {
  const inst = current()
  const s = slot<{ deps?: unknown[]; cleanup?: void | (() => void); ran: boolean }>(() => ({ ran: false }))
  if (s.ran && !depsChanged(s.deps, deps)) return
  s.deps = deps
  s.ran = true
  inst.pending.push(() => {
    if (typeof s.cleanup === 'function') s.cleanup()
    s.cleanup = effect()
  })
}

/** The mocked `react` module: the original, with the hooks replaced by the runtime's. */
export function installHookRuntime<T extends object>(original: T): T {
  const useState = (init: unknown): [unknown, (next: unknown) => void] => {
    const inst = current()
    const s = slot(() => {
      const box: { v: unknown; set: (next: unknown) => void } = {
        v: typeof init === 'function' ? (init as () => unknown)() : init,
        set: (next) => {
          const value = typeof next === 'function' ? (next as (prev: unknown) => unknown)(box.v) : next
          if (Object.is(value, box.v)) return
          box.v = value
          inst.schedule()
        }
      }
      return box
    })
    return [s.v, s.set]
  }
  const useReducer = (
    reducer: (state: unknown, action: unknown) => unknown,
    arg: unknown,
    init?: (arg: unknown) => unknown
  ): [unknown, (action: unknown) => void] => {
    const inst = current()
    const s = slot(() => {
      const box: { v: unknown; reducer: typeof reducer; dispatch: (action: unknown) => void } = {
        v: init ? init(arg) : arg,
        reducer,
        dispatch: (action) => {
          const value = box.reducer(box.v, action)
          if (Object.is(value, box.v)) return
          box.v = value
          inst.schedule()
        }
      }
      return box
    })
    s.reducer = reducer
    return [s.v, s.dispatch]
  }
  const useRef = (init: unknown): { current: unknown } => slot(() => ({ current: init }))
  const useMemo = (factory: () => unknown, deps?: unknown[]): unknown => {
    const s = slot<{ deps?: unknown[]; v: unknown; has: boolean }>(() => ({ v: undefined, has: false }))
    if (!s.has || depsChanged(s.deps, deps)) {
      s.v = factory()
      s.deps = deps
      s.has = true
    }
    return s.v
  }
  return {
    ...original,
    useState,
    useReducer,
    useRef,
    useMemo,
    useCallback: (fn: unknown, deps?: unknown[]) => useMemo(() => fn, deps),
    useEffect: effectHook,
    useLayoutEffect: effectHook,
    useId: () => slot(() => `:r${idCounter++}:`),
    useContext: (ctx: { _currentValue?: unknown }) =>
      contextValues.has(ctx) ? contextValues.get(ctx) : ctx._currentValue
  }
}

/** Supplies the value `useContext(ctx)` returns while a test runs. Cleared with `resetContexts`. */
export function provideContext(ctx: unknown, value: unknown): void {
  contextValues.set(ctx, value)
}
export function resetContexts(): void {
  contextValues.clear()
}

const isElement = (node: unknown): node is El =>
  typeof node === 'object' && node !== null && '$$typeof' in node && 'props' in node

/** Every element in a rendered tree, depth first. */
export function elementsOf(node: unknown, out: El[] = []): El[] {
  if (Array.isArray(node)) node.forEach((n) => elementsOf(n, out))
  else if (isElement(node)) {
    out.push(node)
    elementsOf(node.props.children, out)
  }
  return out
}

export function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (isElement(node)) return textOf(node.props.children)
  return ''
}

export interface Mounted<P extends Props> {
  /** The element tree of the latest render. */
  tree(): unknown
  all(): El[]
  text(): string
  /** Elements whose type is the given host tag or function component. */
  byType(type: unknown): El[]
  /** The one element matching, or a thrown error naming the miss. */
  one(match: (el: El) => boolean, what: string): El
  /** Replaces props and renders again. */
  update(next: Partial<P>): void
  /** Lets queued state updates render and their effects run. */
  settle(): Promise<void>
  unmount(): void
  renders(): number
}

/** Mounts `component` and runs its first render and effects. State changes re-render on a microtask. */
export function mountComponent<P extends Props>(component: (props: P) => unknown, initial: P): Mounted<P> {
  let props = initial
  let tree: unknown = null
  let renders = 0
  const inst: Instance = {
    slots: [],
    cursor: 0,
    scheduled: false,
    unmounted: false,
    pending: [],
    schedule: () => {
      if (inst.scheduled || inst.unmounted) return
      inst.scheduled = true
      queueMicrotask(() => {
        inst.scheduled = false
        if (!inst.unmounted) render()
      })
    }
  }
  const render = (): void => {
    inst.cursor = 0
    inst.pending = []
    const previous = active
    active = inst
    try {
      tree = component(props)
      renders += 1
    } finally {
      active = previous
    }
    const effects = inst.pending
    inst.pending = []
    for (const run of effects) run()
  }
  render()
  const mounted: Mounted<P> = {
    tree: () => tree,
    all: () => elementsOf(tree),
    text: () => textOf(tree),
    byType: (type) => elementsOf(tree).filter((e) => e.type === type),
    one: (match, what) => {
      const found = elementsOf(tree).filter(match)
      if (found.length !== 1) throw new Error(`expected exactly one ${what}, found ${found.length}`)
      return found[0]!
    },
    update: (next) => {
      props = { ...props, ...next }
      render()
    },
    settle: async () => {
      // Microtasks first, then one macrotask turn (setImmediate is not faked by the timer tests), then the renders
      // and continuations that turn queued.
      for (let i = 0; i < 100; i += 1) await Promise.resolve()
      await new Promise<void>((resolve) => setImmediate(resolve))
      for (let i = 0; i < 100; i += 1) await Promise.resolve()
    },
    unmount: () => {
      if (inst.unmounted) return
      inst.unmounted = true
      for (const s of inst.slots) if (s && typeof s.cleanup === 'function') s.cleanup()
    },
    renders: () => renders
  }
  return mounted
}

/** A promise a test settles by hand, to land a result after the user has moved on. */
export interface Deferred<T> {
  promise: Promise<T>
  resolve(value: T): void
  reject(error: unknown): void
}
export function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}
