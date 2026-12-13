/**
 * Interactive hover, iPad touch (`pointerdown`), crosshair scrubbing, spotlight dimming,
 * ring readout swap, heatmap legend filtering, glassmorphic tooltips for all 7 Bklit components,
 * plus click/tap toggling for plain-English `(?)` definition popovers.
 * Idempotent per container (guarded with a data flag so rerenders bind cleanly).
 */

let bkTipEl: HTMLDivElement | null = null
let pinnedTouchTarget: Element | null = null
let globalDismissBound = false

function ensureTip(): HTMLDivElement {
  if (bkTipEl && document.body.contains(bkTipEl)) return bkTipEl
  bkTipEl = document.createElement('div')
  bkTipEl.className = 'bk-tooltip'
  bkTipEl.setAttribute('role', 'tooltip')
  bkTipEl.hidden = true
  document.body.appendChild(bkTipEl)
  return bkTipEl
}

function showTip(text: string, clientX: number, clientY: number): void {
  var tip = ensureTip()
  tip.textContent = text
  tip.hidden = false
  var x = Math.min(window.innerWidth - 310, Math.max(10, Math.round(clientX + 14)))
  var y = Math.min(window.innerHeight - 56, Math.max(10, Math.round(clientY + 14)))
  tip.style.left = x + 'px'
  tip.style.top = y + 'px'
}

function showTipNearEl(text: string, el: Element): void {
  var rect = el.getBoundingClientRect()
  showTip(text, rect.left + rect.width / 2, rect.top + rect.height / 2)
}

function hideTip(): void {
  pinnedTouchTarget = null
  if (bkTipEl) bkTipEl.hidden = true
}

function bindGlobalDismiss(): void {
  if (globalDismissBound || typeof document === 'undefined') return
  globalDismissBound = true
  document.addEventListener('pointerdown', function (ev) {
    var target = ev.target as Element | null
    if (pinnedTouchTarget && (!target || !target.closest('[data-bk-tip]'))) {
      hideTip()
    }
    if (!target || !target.closest('[data-info-wrap]')) {
      document.querySelectorAll<HTMLElement>('[data-info-wrap].is-open').forEach(function (w) {
        w.classList.remove('is-open')
        var b = w.querySelector<HTMLElement>('[data-info-pop]')
        if (b) b.setAttribute('aria-expanded', 'false')
      })
    }
  })
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape') {
      hideTip()
      document.querySelectorAll<HTMLElement>('[data-info-wrap].is-open').forEach(function (w) {
        w.classList.remove('is-open')
        var b = w.querySelector<HTMLElement>('[data-info-pop]')
        if (b) b.setAttribute('aria-expanded', 'false')
      })
    }
  })
}

function bindScrubChart(wrap: Element): void {
  if ((wrap as any).__bkScrubBound) return
  ;(wrap as any).__bkScrubBound = true
  var crosshair = wrap.querySelector<SVGLineElement>('[data-bk-crosshair]')
  var dot = wrap.querySelector<SVGCircleElement>('[data-bk-focus-dot]')
  var ring = wrap.querySelector<SVGCircleElement>('[data-bk-focus-ring]')
  var bars = wrap.querySelectorAll<SVGElement>('[data-bk-bar-idx]')

  var clear = function (): void {
    wrap.classList.remove('is-scrubbing')
    if (crosshair) crosshair.setAttribute('hidden', '')
    if (dot) dot.setAttribute('hidden', '')
    if (ring) ring.setAttribute('hidden', '')
    bars.forEach(function (b) {
      b.classList.remove('is-active')
    })
    hideTip()
  }

  wrap.querySelectorAll<SVGElement>('[data-bk-col]').forEach(function (col) {
    var idx = col.getAttribute('data-bk-col') || ''
    var x = col.getAttribute('data-x') || '0'
    var y = col.getAttribute('data-y') || '0'
    var tip = col.getAttribute('data-bk-tip') || ''

    var activate = function (clientX: number, clientY: number): void {
      wrap.classList.add('is-scrubbing')
      if (crosshair) {
        crosshair.setAttribute('x1', x)
        crosshair.setAttribute('x2', x)
        crosshair.removeAttribute('hidden')
      }
      if (dot) {
        dot.setAttribute('cx', x)
        dot.setAttribute('cy', y)
        dot.removeAttribute('hidden')
      }
      if (ring) {
        ring.setAttribute('cx', x)
        ring.setAttribute('cy', y)
        ring.removeAttribute('hidden')
      }
      bars.forEach(function (b) {
        b.classList.toggle('is-active', b.getAttribute('data-bk-bar-idx') === idx)
      })
      if (tip) showTip(tip, clientX, clientY)
    }

    col.addEventListener('mousemove', function (ev) {
      activate((ev as MouseEvent).clientX, (ev as MouseEvent).clientY)
    })
    col.addEventListener('pointerdown', function (ev) {
      var pe = ev as PointerEvent
      if (pe.pointerType === 'mouse') return
      if (pinnedTouchTarget === col) {
        clear()
      } else {
        pinnedTouchTarget = col
        activate(pe.clientX, pe.clientY)
      }
    })
  })

  wrap.addEventListener('mouseleave', clear)
}

export function bindBklitCharts(root: ParentNode): void {
  if (typeof document === 'undefined') return
  bindGlobalDismiss()

  // 0. Plain-English (?) info popovers (click/tap toggle in addition to CSS hover/focus)
  root.querySelectorAll<HTMLElement>('[data-info-pop]').forEach(function (btn) {
    if ((btn as any).__infoBound) return
    ;(btn as any).__infoBound = true
    btn.addEventListener('click', function (ev) {
      ev.stopPropagation()
      var wrap = btn.closest<HTMLElement>('[data-info-wrap]')
      if (!wrap) return
      var willOpen = !wrap.classList.contains('is-open')
      document.querySelectorAll<HTMLElement>('[data-info-wrap].is-open').forEach(function (other) {
        other.classList.remove('is-open')
        var b = other.querySelector<HTMLElement>('[data-info-pop]')
        if (b) b.setAttribute('aria-expanded', 'false')
      })
      wrap.classList.toggle('is-open', willOpen)
      btn.setAttribute('aria-expanded', willOpen ? 'true' : 'false')
    })
  })

  // 1. Funnel spotlight
  root.querySelectorAll<HTMLElement>('[data-bk-funnel]').forEach(function (wrap) {
    if ((wrap as any).__bkBound) return
    ;(wrap as any).__bkBound = true
    var stages = wrap.querySelectorAll<SVGElement>('[data-bk-funnel-stage]')
    var clear = function (): void {
      wrap.classList.remove('is-hovering')
      stages.forEach(function (s) {
        s.classList.remove('is-active')
      })
      hideTip()
    }
    stages.forEach(function (stage) {
      var tip = stage.getAttribute('data-bk-tip') || ''
      var activate = function (clientX?: number, clientY?: number): void {
        wrap.classList.add('is-hovering')
        stages.forEach(function (s) {
          s.classList.toggle('is-active', s === stage)
        })
        if (tip) {
          if (clientX != null && clientY != null) showTip(tip, clientX, clientY)
          else showTipNearEl(tip, stage)
        }
      }
      stage.addEventListener('mousemove', function (ev) {
        activate((ev as MouseEvent).clientX, (ev as MouseEvent).clientY)
      })
      stage.addEventListener('pointerdown', function (ev) {
        var pe = ev as PointerEvent
        if (pe.pointerType !== 'mouse') {
          pinnedTouchTarget = stage
          activate(pe.clientX, pe.clientY)
        }
      })
      stage.addEventListener('focus', function () {
        activate()
      })
      stage.addEventListener('mouseleave', clear)
      stage.addEventListener('blur', clear)
    })
  })

  // 2. Composed, Live Line, and Sparkline scrub crosshairs
  root.querySelectorAll('[data-bk-composed], [data-bk-live-chart], [data-bk-spark]').forEach(bindScrubChart)

  // 3. Ring chart interactive legend + dynamic center readout
  root.querySelectorAll<HTMLElement>('[data-bk-ring]').forEach(function (card) {
    if ((card as any).__bkBound) return
    ;(card as any).__bkBound = true
    var defVal = card.getAttribute('data-default-val') || ''
    var defLbl = card.getAttribute('data-default-lbl') || ''
    var centerVal = card.querySelector<SVGTextElement>('[data-bk-ring-center-val]')
    var centerLbl = card.querySelector<SVGTextElement>('[data-bk-ring-center-lbl]')
    var groups = card.querySelectorAll<SVGElement>('[data-bk-ring-idx]')
    var rows = card.querySelectorAll<HTMLElement>('[data-bk-ring-leg]')

    var activate = function (idx: string, val: string, lbl: string): void {
      card.classList.add('is-hovering')
      groups.forEach(function (g) {
        g.classList.toggle('is-active', g.getAttribute('data-bk-ring-idx') === idx)
      })
      rows.forEach(function (r) {
        r.classList.toggle('is-active', r.getAttribute('data-bk-ring-leg') === idx)
      })
      if (centerVal) centerVal.textContent = val
      if (centerLbl) centerLbl.textContent = lbl
    }

    var reset = function (): void {
      card.classList.remove('is-hovering')
      groups.forEach(function (g) {
        g.classList.remove('is-active')
      })
      rows.forEach(function (r) {
        r.classList.remove('is-active')
      })
      if (centerVal) centerVal.textContent = defVal
      if (centerLbl) centerLbl.textContent = defLbl
      hideTip()
    }

    groups.forEach(function (g) {
      var idx = g.getAttribute('data-bk-ring-idx') || '0'
      var val = g.getAttribute('data-bk-ring-val') || defVal
      var lbl = g.getAttribute('data-bk-ring-lbl') || defLbl
      var tip = g.getAttribute('data-bk-tip') || ''
      g.addEventListener('mousemove', function (ev) {
        activate(idx, val, lbl)
        if (tip) showTip(tip, (ev as MouseEvent).clientX, (ev as MouseEvent).clientY)
      })
      g.addEventListener('pointerdown', function (ev) {
        var pe = ev as PointerEvent
        if (pe.pointerType === 'mouse') return
        if (pinnedTouchTarget === g) {
          reset()
        } else {
          pinnedTouchTarget = g
          activate(idx, val, lbl)
          if (tip) showTip(tip, pe.clientX, pe.clientY)
        }
      })
      g.addEventListener('focus', function () {
        activate(idx, val, lbl)
      })
      g.addEventListener('mouseleave', reset)
      g.addEventListener('blur', reset)
    })

    rows.forEach(function (r) {
      var idx = r.getAttribute('data-bk-ring-leg') || '0'
      var val = r.getAttribute('data-bk-ring-val') || defVal
      var lbl = r.getAttribute('data-bk-ring-lbl') || defLbl
      r.addEventListener('mouseenter', function () {
        activate(idx, val, lbl)
      })
      r.addEventListener('click', function () {
        activate(idx, val, lbl)
      })
      r.addEventListener('focus', function () {
        activate(idx, val, lbl)
      })
      r.addEventListener('mouseleave', reset)
      r.addEventListener('blur', reset)
    })
  })

  // 4. Heatmap interactive level legend + cell tooltips
  root.querySelectorAll<HTMLElement>('[data-bk-heatmap]').forEach(function (wrap) {
    if ((wrap as any).__bkBound) return
    ;(wrap as any).__bkBound = true
    var lockedLvl = ''
    var swatches = wrap.querySelectorAll<HTMLElement>('[data-bk-heat-lvl]')
    var cells = wrap.querySelectorAll<HTMLElement>('[data-bk-heat-cell]')

    var applyLevel = function (lvl: string): void {
      wrap.classList.toggle('is-filtering', Boolean(lvl))
      swatches.forEach(function (s) {
        s.classList.toggle('is-active', Boolean(lvl) && s.getAttribute('data-bk-heat-lvl') === lvl)
      })
      cells.forEach(function (c) {
        c.classList.toggle('is-match', Boolean(lvl) && c.getAttribute('data-lvl') === lvl)
      })
    }

    swatches.forEach(function (sw) {
      var lvl = sw.getAttribute('data-bk-heat-lvl') || ''
      sw.addEventListener('mouseenter', function () {
        if (!lockedLvl) applyLevel(lvl)
      })
      sw.addEventListener('mouseleave', function () {
        if (!lockedLvl) applyLevel('')
      })
      sw.addEventListener('click', function () {
        lockedLvl = lockedLvl === lvl ? '' : lvl
        applyLevel(lockedLvl)
      })
    })
  })

  // 5. Generic glassmorphic tooltips for Waterfall, Gauge, Heatmap cells (hover + iPad touch tap)
  root.querySelectorAll<Element>('[data-bk-tip]').forEach(function (el) {
    if (
      el.hasAttribute('data-bk-col') ||
      el.hasAttribute('data-bk-funnel-stage') ||
      el.hasAttribute('data-bk-ring-idx')
    ) {
      return
    }
    if ((el as any).__bkTipBound) return
    ;(el as any).__bkTipBound = true
    var tip = el.getAttribute('data-bk-tip') || ''
    if (!tip) return
    el.addEventListener('mousemove', function (ev) {
      showTip(tip, (ev as MouseEvent).clientX, (ev as MouseEvent).clientY)
    })
    el.addEventListener('pointerdown', function (ev) {
      var pe = ev as PointerEvent
      if (pe.pointerType === 'mouse') return
      if (pinnedTouchTarget === el) {
        hideTip()
      } else {
        pinnedTouchTarget = el
        showTip(tip, pe.clientX, pe.clientY)
      }
    })
    el.addEventListener('focus', function () {
      showTipNearEl(tip, el)
    })
    el.addEventListener('mouseleave', hideTip)
    el.addEventListener('blur', hideTip)
  })
}
