/**
 * Generation-fenced async sleep/wake coordinator.
 * Serializes suspend, resume, lock-screen, and unlock-screen transitions while advancing a
 * monotonic generation counter so stale pre-sleep audio or HUD recovery callbacks are fenced
 * off and never race post-wake recovery.
 */

export type PowerTransitionEvent = 'suspend' | 'resume' | 'lock-screen' | 'unlock-screen'

export type PowerLifecycleState = 'awake' | 'suspended' | 'locked'

export type PowerState =
  | { kind: 'awake' }
  | { kind: 'locked' }
  | { kind: 'suspended'; lockedBeforeSuspend: boolean }

export interface PowerTransitionContext {
  readonly event: PowerTransitionEvent
  readonly generation: number
  /** True once a newer transition has been enqueued and superseded this callback. */
  isStale(): boolean
  /** Runs `fn` only if this transition is still the active generation; returns null if fenced. */
  runIfCurrent<T>(fn: () => T | Promise<T>): Promise<T | null>
}

export type PowerTransitionHandler = (ctx: PowerTransitionContext) => void | Promise<void>

export interface PowerMonitorLike {
  on(event: PowerTransitionEvent, listener: () => void): unknown
  removeListener(event: PowerTransitionEvent, listener: () => void): unknown
  getMaxListeners?(): number
  setMaxListeners?(n: number): unknown
  listenerCount?(event: PowerTransitionEvent): number
}

export interface PowerTransitionCoordinatorOptions {
  onSuspend?: PowerTransitionHandler
  onResume?: PowerTransitionHandler
  onLockScreen?: PowerTransitionHandler
  onUnlockScreen?: PowerTransitionHandler
  onError?: (event: PowerTransitionEvent, generation: number, error: unknown) => void
  now?: () => number
}

export interface PowerTransitionSnapshot {
  generation: number
  state: PowerLifecycleState
  isSuspended: boolean
  isLocked: boolean
  lastEvent: PowerTransitionEvent | null
  lastTransitionAt: number | null
  inFlight: boolean
}

export interface PowerTransitionCoordinator {
  /** Enqueues a transition, immediately advancing generation to fence stale work. */
  handle(event: PowerTransitionEvent): Promise<boolean>
  /** Attaches to an Electron powerMonitor-shaped emitter and returns a dispose function. */
  attach(powerMonitor: PowerMonitorLike): () => void
  /** Returns true when `generation` still matches the latest enqueued transition. */
  isCurrent(generation: number): boolean
  /** Resolves once all currently queued transitions have settled. */
  whenIdle(): Promise<void>
  getSnapshot(): PowerTransitionSnapshot
}

export function createPowerTransitionCoordinator(
  options: PowerTransitionCoordinatorOptions = {}
): PowerTransitionCoordinator {
  const now = options.now ?? Date.now
  let generation = 0
  let powerState: PowerState = { kind: 'awake' }
  let lastEvent: PowerTransitionEvent | null = null
  let lastTransitionAt: number | null = null
  let inFlightCount = 0
  let tail: Promise<void> = Promise.resolve()

  const handlerFor = (event: PowerTransitionEvent): PowerTransitionHandler | undefined => {
    switch (event) {
      case 'suspend':
        return options.onSuspend
      case 'resume':
        return options.onResume
      case 'lock-screen':
        return options.onLockScreen
      case 'unlock-screen':
        return options.onUnlockScreen
    }
  }

  const transitionState = (current: PowerState, event: PowerTransitionEvent): PowerState => {
    switch (event) {
      case 'suspend':
        if (current.kind === 'suspended') return current
        return { kind: 'suspended', lockedBeforeSuspend: current.kind === 'locked' }
      case 'resume':
        if (current.kind === 'suspended') {
          return current.lockedBeforeSuspend ? { kind: 'locked' } : { kind: 'awake' }
        }
        return current
      case 'lock-screen':
        if (current.kind === 'suspended') {
          return { kind: 'suspended', lockedBeforeSuspend: true }
        }
        return { kind: 'locked' }
      case 'unlock-screen':
        // On macOS, unlock-screen can arrive without a preceding resume; treat device as awake.
        return { kind: 'awake' }
    }
  }

  const updateState = (event: PowerTransitionEvent): void => {
    powerState = transitionState(powerState, event)
    lastEvent = event
    lastTransitionAt = now()
  }

  const isCurrent = (gen: number): boolean => gen === generation

  const handle = (event: PowerTransitionEvent): Promise<boolean> => {
    const wasIdle = inFlightCount === 0
    generation += 1
    const myGen = generation
    updateState(event)
    inFlightCount += 1

    const run = async (): Promise<boolean> => {
      if (!isCurrent(myGen)) return false

      const ctx: PowerTransitionContext = {
        event,
        generation: myGen,
        isStale: () => !isCurrent(myGen),
        runIfCurrent: async <T>(fn: () => T | Promise<T>): Promise<T | null> => {
          if (!isCurrent(myGen)) return null
          return await fn()
        }
      }

      const handler = handlerFor(event)
      if (!handler) return isCurrent(myGen)

      try {
        await handler(ctx)
        return isCurrent(myGen)
      } catch (error) {
        options.onError?.(event, myGen, error)
        return false
      }
    }

    // Reserve the next tail slot synchronously BEFORE running handler so re-entrant handle() calls serialize.
    const prevTail = tail
    let releaseTail!: () => void
    tail = new Promise<void>((resolve) => {
      releaseTail = resolve
    })
    const finish = (): void => {
      inFlightCount = Math.max(0, inFlightCount - 1)
      releaseTail()
    }
    const resultPromise = wasIdle ? run() : prevTail.then(run)
    void resultPromise.then(finish, finish)
    return resultPromise
  }

  const attach = (powerMonitor: PowerMonitorLike): (() => void) => {
    const events: PowerTransitionEvent[] = ['suspend', 'resume', 'lock-screen', 'unlock-screen']
    if (typeof powerMonitor.getMaxListeners === 'function' && typeof powerMonitor.setMaxListeners === 'function') {
      const currentMax = powerMonitor.getMaxListeners()
      if (currentMax > 0 && currentMax < 24) {
        powerMonitor.setMaxListeners(24)
      }
    }
    const listeners = new Map<PowerTransitionEvent, () => void>()
    for (const event of events) {
      const listener = (): void => {
        void handle(event)
      }
      listeners.set(event, listener)
      powerMonitor.on(event, listener)
    }
    let disposed = false
    return () => {
      if (disposed) return
      disposed = true
      for (const [event, listener] of listeners) {
        powerMonitor.removeListener(event, listener)
      }
      listeners.clear()
    }
  }

  const getSnapshot = (): PowerTransitionSnapshot => ({
    generation,
    state: powerState.kind,
    isSuspended: powerState.kind === 'suspended',
    isLocked: powerState.kind === 'locked' || (powerState.kind === 'suspended' && powerState.lockedBeforeSuspend),
    lastEvent,
    lastTransitionAt,
    inFlight: inFlightCount > 0
  })

  return {
    handle,
    attach,
    isCurrent,
    whenIdle: () => tail,
    getSnapshot
  }
}
