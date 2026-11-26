import type { IpcRenderer } from 'electron'
import { COACH_EDGE_ACT, COACH_EDGE_IPC, COACH_EDGE_STATE, type CoachEdgeAction } from '../shared/coach-edge'

/**
 * The bridge between the overlay (which runs the coach and publishes its view) and the right-edge coach window
 * (which draws it and sends taps back). Only the overlay's publish and the edge window's calls are accepted in main.
 */
export function createCoachEdgePreloadApi(
  ipc: Pick<IpcRenderer, 'invoke' | 'on' | 'removeListener'>
): {
  coachEdge: {
    /** The overlay publishes the coach's view, or `{ enabled: false }` when the coach is off. */
    publish(view: unknown): Promise<void>
    /** The edge window asks main to open or shut itself, or sends one tap back to the overlay. */
    open(heightPx?: number): Promise<void>
    shut(): Promise<void>
    act(action: CoachEdgeAction): Promise<void>
    /** True while the pointer is inside the coach chrome. */
    hit(inside: boolean): Promise<void>
    /** The edge window listens for the published view. Returns the unsubscribe. */
    onView(listener: (view: unknown) => void): () => void
    /** The overlay listens for taps from the edge window. Returns the unsubscribe. */
    onAct(listener: (action: unknown) => void): () => void
  }
} {
  const listen = (channel: string, listener: (payload: unknown) => void): (() => void) => {
    const handler = (_event: unknown, payload: unknown): void => listener(payload)
    ipc.on(channel, handler)
    return () => void ipc.removeListener(channel, handler)
  }
  const call = (op: string, payload?: unknown): Promise<void> =>
    ipc.invoke(COACH_EDGE_IPC, op, payload).then(() => undefined)
  return {
    coachEdge: {
      publish: (view) => call('state', view),
      open: (heightPx?: number) => call('open', heightPx),
      shut: () => call('shut'),
      act: (action) => call('act', action),
      hit: (inside: boolean) => call('hit', inside),
      onView: (listener) => listen(COACH_EDGE_STATE, listener),
      onAct: (listener) => listen(COACH_EDGE_ACT, listener)
    }
  }
}
