/** Within this many px of the end a scroller is "at live". */
export const AT_END_PX = 24

export function isScrolledToEnd(el: Pick<HTMLElement, 'scrollHeight' | 'scrollTop' | 'clientHeight'>): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= AT_END_PX
}
