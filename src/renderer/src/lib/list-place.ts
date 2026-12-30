/**
 * Where the person was in the History list, kept for Back from a meeting opened there: 'Show all' and the scroll
 * position. App rebuilds the list on the way back. Any other way to History starts at the top.
 */
import { useLayoutEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react'
import type { RendererView } from '@shared/renderer-view'

const place = { showAll: false, top: 0 }
/** True from leaving History for a meeting until History is shown again or another view is opened. */
let back = false

/** Told of every view change (useTransitionView). */
export function keepListPlace(from: RendererView, to: RendererView): void {
  if (from === to) return
  if (from === 'history' && to === 'review') back = true
  else if (from !== 'review' || to !== 'history') back = false
}

/** True when `node` is the list or a box around it: in the window the panel around the list is what scrolls. */
function holds(node: Node, list: Node): boolean {
  for (let at: Node | null = list; at; at = at.parentNode) if (at === node) return true
  return false
}

/** 'Show all' of the History list; the list in `listRef` returns to its place once `ready` (every row is in). */
export function useListPlace(
  listRef: RefObject<HTMLDivElement>,
  ready: boolean
): [boolean, Dispatch<SetStateAction<boolean>>] {
  const [kept] = useState(() => (back ? { ...place } : { showAll: false, top: 0 }))
  const [showAll, setShowAll] = useState(kept.showAll)
  const pending = useRef(kept.top)
  useLayoutEffect(() => {
    back = false
    place.top = pending.current
    // Followed as the person scrolls: once the view is switching, the list has lost its height and reads 0.
    const follow = (event: Event): void => {
      const box = event.target as HTMLElement
      if (listRef.current && holds(box, listRef.current)) place.top = box.scrollTop
    }
    document.addEventListener('scroll', follow, true)
    return () => document.removeEventListener('scroll', follow, true)
  }, [listRef])
  useLayoutEffect(() => {
    place.showAll = showAll
  }, [showAll])
  useLayoutEffect(() => {
    if (!ready || !pending.current) return
    // The first box from the list outwards that takes the position is the one that scrolls.
    for (let box = listRef.current as HTMLElement | null; box?.nodeType === 1; box = box.parentNode as HTMLElement) {
      box.scrollTop = pending.current
      if (box.scrollTop) break
    }
    pending.current = 0
  }, [ready, listRef])
  return [showAll, setShowAll]
}
