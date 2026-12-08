import { useEffect, useRef, useState } from 'react'
import {
  DICTATION_EDGE_SIDES,
  DICTATION_HUD_STYLES,
  DICTATION_PILL_LAYOUTS,
  GLASS_ORB_SIZES,
  GLASS_ORB_TINTS,
  type DictationEdgeSide,
  type DictationHudStyle,
  type DictationPillLayout,
  type DictationSettings,
  type GlassOrbSize,
  type GlassOrbTint
} from '@shared/dictation-options'
import { createFrameLoop } from '../../lib/decorative-frame-loop'
import { prefersReducedMotion, subscribeReducedMotion } from '../../lib/orb-motion'
import { ctl } from '../../ui/ctl'
import { opticalCenterForMark } from '../../ui/optical-center'
import { ToggleRow } from '../../ui/Toggle'

export interface IndicatorDisplayOption {
  readonly id: string
  readonly label: string
}

export const INDICATOR_STYLE_CARDS: ReadonlyArray<{
  readonly id: DictationHudStyle
  readonly title: string
  readonly caption: string
}> = [
  { id: 'pill', title: 'Bottom Pill', caption: 'Floating bar above the dock.' },
  { id: 'caret', title: 'Caret Dot', caption: 'Tiny dot beside your cursor.' },
  { id: 'glass', title: 'Glass Orb', caption: 'Translucent voice sphere.' },
  { id: 'circle', title: 'Glass Circle', caption: 'Floating disc with radial ticks.' },
  { id: 'edge', title: 'Screen Edge', caption: 'Glow strip along the edge.' },
  { id: 'slit', title: 'Bezel Slit', caption: 'Thin bottom-edge hairline.' },
  { id: 'sliver', title: 'Left Sliver', caption: 'Slim tab on the left edge.' },
  { id: 'chamfer', title: 'Corner Chamfer', caption: 'Arc tucked in the bottom-left.' },
  { id: 'pip', title: 'Window Pip', caption: 'Aperture dot in window corner.' },
  { id: 'notch', title: 'Top Notch', caption: 'Drop-down bar from the top notch.' }
]

const PILL_LABELS: Record<DictationPillLayout, string> = { glass: 'Glass', compact: 'Compact', minimal: 'Minimal' }
const TINT_LABELS: Record<GlassOrbTint, string> = {
  clear: 'Clear', violet: 'Violet', blue: 'Blue', mint: 'Mint', amber: 'Amber', pink: 'Pink', graphite: 'Graphite'
}
const SIZE_LABELS: Record<GlassOrbSize, string> = { small: 'Small', medium: 'Medium', large: 'Large' }
const EDGE_LABELS: Record<DictationEdgeSide, string> = { bottom: 'Bottom', left: 'Left' }
const PULSE_DURATION_MS = 1_800
const CIRCLE_TICK_INDEXES = Array.from({ length: 18 }, (_, i) => i)
const CHAMFER_INNER_INDEXES = [0, 1, 2, 3]
const CHAMFER_OUTER_INDEXES = [0, 1, 2, 3, 4, 5]
const CIRCLE_OPTICAL = opticalCenterForMark('mic', 18)

const segCls = (on: boolean): string =>
  `no-drag cl-focus rounded-md border px-2 py-1 text-[11px] font-medium ${
    on
      ? 'border-[var(--cl-primary)] bg-[var(--cl-primary-soft)] text-[color:var(--cl-foreground)]'
      : 'border-[var(--cl-border)] text-[color:var(--cl-muted-foreground)]'
  }`

function MiniPreview({
  style,
  selected,
  animated,
  energy,
  tint,
  edgeSide
}: {
  style: DictationHudStyle
  selected: boolean
  animated: boolean
  energy: number
  tint: GlassOrbTint
  edgeSide: DictationEdgeSide
}): JSX.Element {
  const activeAnim = animated && (selected || energy > 0.02)
  const pulse = activeAnim ? 'animate-pulse' : ''
  const boost = animated ? energy : 0

  return (
    <div
      className="relative flex h-11 w-full items-center justify-center overflow-hidden rounded-md border border-[var(--cl-border)] bg-[var(--cl-bg)]"
      data-indicator-preview={style}
      data-indicator-animated={activeAnim ? 'true' : 'false'}
      aria-hidden="true"
    >
      {style === 'pill' && (
        <span className={`flex items-center gap-1 rounded-full border border-[var(--color-hud-border-active)] bg-[var(--color-hud-surface)] px-2 py-1 ${pulse}`}>
          <span className="h-1.5 w-1.5 rounded-full bg-[var(--color-hud-accent)]" />
          <span className="flex h-2.5 items-center gap-0.5">
            {[40, 70, 100, 75, 45].map((pct, i) => (
              <span
                key={i}
                className="block w-0.5 rounded-full bg-[var(--color-hud-ink)]"
                style={{ height: `${Math.min(100, Math.round(pct * (0.65 + 0.55 * (boost || 0.6))))}%` }}
              />
            ))}
          </span>
        </span>
      )}
      {style === 'caret' && (
        <span className="flex items-center gap-1.5">
          <span className="block h-4 w-px bg-[var(--color-hud-ink-muted)]" />
          <span
            className={`grid h-4 w-4 place-items-center rounded-full border border-[var(--color-hud-accent)] bg-[var(--color-hud-surface-strong)] ${pulse}`}
            style={{ transform: boost > 0 ? `scale(${1 + boost * 0.14})` : undefined }}
          >
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--color-hud-ink)]" />
          </span>
        </span>
      )}
      {style === 'glass' && (
        <span
          className={`block h-6 w-6 rounded-full ${pulse}`}
          style={{
            background: `radial-gradient(circle at 32% 28%, var(--color-glass-orb-specular) 0%, transparent 40%), radial-gradient(circle at 50% 50%, var(--color-glass-orb-${tint}-core) 0%, var(--color-glass-orb-shell) 86%)`,
            boxShadow: `inset 0 0 0 1px var(--color-glass-orb-${tint}-rim)`,
            transform: boost > 0 ? `scale(${1 + boost * 0.12})` : undefined
          }}
        />
      )}
      {style === 'circle' && (
        <span className={`relative grid h-8 w-8 place-items-center ${pulse}`}>
          {CIRCLE_TICK_INDEXES.map((i) => (
            <span
              key={i}
              className="absolute left-1/2 top-1/2 block h-1 w-[1.5px] rounded-full bg-[var(--color-hud-accent)]"
              style={{
                transform: `translate(-50%, -100%) rotate(${i * 20}deg) translateY(-10px) scaleY(${0.6 + 0.55 * (boost || (i % 3 === 0 ? 0.7 : 0.35))})`,
                opacity: 0.45 + 0.5 * (boost || (i % 2 === 0 ? 0.7 : 0.35))
              }}
            />
          ))}
          <span className="grid h-4 w-4 place-items-center rounded-full border border-[var(--color-hud-border-active)] bg-[var(--color-hud-surface)]">
            <span
              className="h-1.5 w-1.5 rounded-full bg-[var(--color-hud-ink)]"
              style={{ transform: `translate(${CIRCLE_OPTICAL.dx}px, ${CIRCLE_OPTICAL.dy}px)` }}
            />
          </span>
        </span>
      )}
      {style === 'edge' && (
        <span
          className={`absolute rounded-full bg-[var(--color-hud-accent)] ${pulse} ${
            edgeSide === 'left' ? 'left-1 top-2 bottom-2 w-1' : 'bottom-1 left-4 right-4 h-1'
          }`}
          style={{ opacity: 0.65 + boost * 0.35 }}
        />
      )}
      {style === 'slit' && (
        <span className={`absolute bottom-1.5 flex w-12 items-center gap-0.5 ${pulse}`}>
          {[0.3, 0.55, 0.85, 1, 0.85, 0.55, 0.3].map((op, i) => (
            <span
              key={i}
              className="block h-[2.5px] flex-1 rounded-full bg-[var(--color-hud-accent)]"
              style={{ opacity: Math.min(1, op * (0.7 + boost * 0.55)) }}
            />
          ))}
        </span>
      )}
      {style === 'sliver' && (
        <span className={`absolute left-0 top-1.5 bottom-1.5 flex w-2 flex-col items-center justify-center gap-0.5 rounded-r bg-[var(--color-hud-surface-strong)] border-r border-[var(--color-hud-border-active)] ${pulse}`}>
          {[0.4, 0.75, 1, 0.75, 0.4].map((op, i) => (
            <span
              key={i}
              className="block h-1 w-1 rounded-full bg-[var(--color-hud-accent)]"
              style={{ opacity: Math.min(1, op * (0.7 + boost * 0.5)) }}
            />
          ))}
        </span>
      )}
      {style === 'chamfer' && (
        <span className={`absolute bottom-0 left-0 h-7 w-7 overflow-hidden rounded-tr-full border-r border-t border-[var(--color-hud-border-active)] bg-[var(--color-hud-surface-strong)] ${pulse}`}>
          {CHAMFER_INNER_INDEXES.map((i) => (
            <span
              key={`in-${i}`}
              className="absolute bottom-1 left-1 block h-1 w-1 rounded-full bg-[var(--color-hud-ink)]"
              style={{ transform: `rotate(${-12 - i * 22}deg) translateX(9px)`, opacity: 0.6 + boost * 0.4 }}
            />
          ))}
          {CHAMFER_OUTER_INDEXES.map((i) => (
            <span
              key={`out-${i}`}
              className="absolute bottom-1 left-1 block h-1 w-1 rounded-full bg-[var(--color-hud-accent)]"
              style={{ transform: `rotate(${-8 - i * 15}deg) translateX(16px)`, opacity: 0.5 + boost * 0.5 }}
            />
          ))}
        </span>
      )}
      {style === 'pip' && (
        <span className="absolute right-2 top-2 grid h-4 w-4 place-items-center rounded-full border border-[var(--color-hud-accent)] bg-[var(--color-hud-surface-strong)]">
          <span
            className={`h-1.5 w-1.5 rounded-full bg-[var(--color-hud-ink)] ${pulse}`}
            style={{ transform: boost > 0 ? `scale(${0.85 + boost * 0.45})` : undefined }}
          />
        </span>
      )}
      {style === 'notch' && (
        <span
          className={`absolute top-0 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-b-xl border-x border-b border-[var(--color-hud-border-active)] bg-[var(--color-hud-surface-strong)] px-2.5 py-1 ${pulse}`}
        >
          <span className="h-1.5 w-1.5 rounded-full bg-[var(--color-hud-accent)]" />
          <span className="flex h-2.5 items-center gap-0.5">
            {[45, 75, 100, 75, 45].map((pct, i) => (
              <span
                key={i}
                className="block w-0.5 rounded-full bg-[var(--color-hud-ink)]"
                style={{ height: `${Math.min(100, Math.round(pct * (0.65 + 0.55 * (boost || 0.6))))}%` }}
              />
            ))}
          </span>
        </span>
      )}
    </div>
  )
}

/**
 * Interactive 10-Card Live-Animated Indicator Gallery and Multi-Display Pinning (V7)
 * inside Settings > Speech > Dictation. Static crisp poses under prefers-reduced-motion.
 */
export function IndicatorGallery({
  dictation,
  disabled,
  managed,
  managedKeys: managedKeysProp,
  windows,
  displays = [],
  describedBy,
  onChange
}: {
  dictation: DictationSettings
  disabled: boolean
  managed: boolean
  managedKeys?: readonly string[]
  windows: boolean
  displays?: readonly IndicatorDisplayOption[]
  describedBy?: string
  onChange: (next: Partial<DictationSettings>) => void
}): JSX.Element {
  const managedKeys = managedKeysProp ?? (managed ? ['voiceActions'] : [])
  const patch = (next: { voiceActions: Partial<DictationSettings> }): void => onChange(next.voiceActions)
  const [reducedMotion, setReducedMotion] = useState<boolean>(() => prefersReducedMotion())
  const [pulseEnergy, setPulseEnergy] = useState(0)
  const [pulsing, setPulsing] = useState(false)
  const loopRef = useRef<ReturnType<typeof createFrameLoop> | null>(null)

  useEffect(() => subscribeReducedMotion((next) => setReducedMotion(next)), [])
  useEffect(() => {
    return () => {
      loopRef.current?.stop()
      loopRef.current = null
    }
  }, [])

  const triggerTestPulse = (): void => {
    if (disabled) return
    loopRef.current?.stop()
    loopRef.current = null
    if (reducedMotion) {
      setPulsing(true)
      setPulseEnergy(0.75)
      setTimeout(() => {
        setPulsing(false)
        setPulseEnergy(0)
      }, 600)
      return
    }
    const startedAt = performance.now()
    setPulsing(true)
    const loop = createFrameLoop(
      (now) => {
        const elapsed = now - startedAt
        if (elapsed >= PULSE_DURATION_MS) {
          loop.stop()
          loopRef.current = null
          setPulsing(false)
          setPulseEnergy(0)
          return
        }
        const env = Math.sin((elapsed / PULSE_DURATION_MS) * Math.PI)
        const wave = 0.55 + 0.45 * Math.sin(elapsed * 0.018)
        setPulseEnergy(Math.round(env * wave * 100) / 100)
      },
      () => 30
    )
    loopRef.current = loop
    loop.start()
  }

  const activeStyle = DICTATION_HUD_STYLES.includes(dictation.hudStyle) ? dictation.hudStyle : 'pill'
  const pillLayout = DICTATION_PILL_LAYOUTS.includes(dictation.hudPillLayout) ? dictation.hudPillLayout : 'glass'
  const glassTint = GLASS_ORB_TINTS.includes(dictation.hudGlassTint) ? dictation.hudGlassTint : 'violet'
  const glassSize = GLASS_ORB_SIZES.includes(dictation.hudGlassSize) ? dictation.hudGlassSize : 'medium'
  const edgeSide = DICTATION_EDGE_SIDES.includes(dictation.hudEdgeSide) ? dictation.hudEdgeSide : 'bottom'
  const idleOpacityPct = Math.round(Math.min(1, Math.max(0.35, dictation.hudGlassIdleOpacity ?? 0.85)) * 100)
  const animated = !reducedMotion && !disabled
  const displayOptions: IndicatorDisplayOption[] =
    dictation.hudDisplayId && !displays.some((d) => d.id === dictation.hudDisplayId)
      ? [...displays, { id: dictation.hudDisplayId, label: `Display ${dictation.hudDisplayId}` }]
      : [...displays]

  return (
    <div className="mt-1 flex flex-col gap-2 border-t border-[var(--cl-border)] px-1 pt-2 pb-1" data-indicator-gallery>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[13px] font-medium text-[color:var(--cl-foreground)]">Dictation indicator</span>
        <div className="flex items-center gap-2">
          <span className="text-[11px] text-[color:var(--cl-muted-foreground)]">
            {INDICATOR_STYLE_CARDS.find((c) => c.id === activeStyle)?.title}
          </span>
          <button
            type="button"
            disabled={disabled}
            data-indicator-test-pulse
            data-pulsing={pulsing ? 'true' : 'false'}
            onClick={triggerTestPulse}
            className={segCls(pulsing)}
          >
            Test pulse
          </button>
        </div>
      </div>

      <div
        role="radiogroup"
        aria-label="Dictation indicator style"
        aria-describedby={describedBy}
        className="grid grid-cols-3 gap-1.5"
      >
        {INDICATOR_STYLE_CARDS.map((card) => {
          const on = activeStyle === card.id
          return (
            <button
              key={card.id}
              type="button"
              role="radio"
              aria-checked={on}
              disabled={disabled}
              data-indicator-card={card.id}
              onClick={() => onChange({ hudStyle: card.id })}
              className={[
                'no-drag cl-focus flex flex-col gap-1 rounded-lg border p-1.5 text-left transition-colors',
                on ? 'border-[var(--cl-primary)] bg-[var(--cl-primary-soft)]' : 'border-[var(--cl-border)] bg-transparent hover:bg-white/[0.04]',
                disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'
              ].join(' ')}
            >
              <MiniPreview
                style={card.id}
                selected={on}
                animated={animated}
                energy={pulseEnergy}
                tint={glassTint}
                edgeSide={edgeSide}
              />
              <span className="text-[12px] font-medium leading-tight text-[color:var(--cl-foreground)]">{card.title}</span>
              <span className="text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">{card.caption}</span>
            </button>
          )
        })}
      </div>

      {activeStyle === 'pill' && (
        <div className="flex items-center justify-between gap-2 py-0.5">
          <span className="text-[12px] text-[color:var(--cl-foreground)]">Pill layout</span>
          <div role="radiogroup" aria-label="Pill layout" className="flex gap-1">
            {DICTATION_PILL_LAYOUTS.map((layout) => (
              <button
                key={layout}
                type="button"
                role="radio"
                aria-checked={pillLayout === layout}
                disabled={disabled}
                onClick={() => onChange({ hudPillLayout: layout })}
                className={segCls(pillLayout === layout)}
              >
                {PILL_LABELS[layout]}
              </button>
            ))}
          </div>
        </div>
      )}

      {activeStyle === 'glass' && (
        <div className="flex flex-col gap-1.5 py-0.5" data-glass-orb-controls>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] text-[color:var(--cl-foreground)]">Tint</span>
            <div role="radiogroup" aria-label="Glass orb tint" className="flex flex-wrap gap-1.5">
              {GLASS_ORB_TINTS.map((t) => (
                <button
                  key={t}
                  type="button"
                  role="radio"
                  aria-checked={glassTint === t}
                  aria-label={TINT_LABELS[t]}
                  title={TINT_LABELS[t]}
                  disabled={disabled}
                  onClick={() => onChange({ hudGlassTint: t })}
                  className={`no-drag cl-focus h-5 w-5 rounded-full border ${
                    glassTint === t ? 'border-[var(--cl-foreground)] ring-1 ring-[var(--cl-primary)]' : 'border-[var(--cl-border)]'
                  }`}
                  style={{ background: `var(--color-glass-orb-${t}-core)` }}
                />
              ))}
            </div>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] text-[color:var(--cl-foreground)]">Size</span>
            <div role="radiogroup" aria-label="Glass orb size" className="flex gap-1">
              {GLASS_ORB_SIZES.map((s) => (
                <button
                  key={s}
                  type="button"
                  role="radio"
                  aria-checked={glassSize === s}
                  disabled={disabled}
                  onClick={() => onChange({ hudGlassSize: s })}
                  className={segCls(glassSize === s)}
                >
                  {SIZE_LABELS[s]}
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="dictation-glass-opacity" className="text-[12px] text-[color:var(--cl-foreground)]">
              Idle opacity
            </label>
            <div className="flex items-center gap-2">
              <input
                id="dictation-glass-opacity"
                type="range"
                min={35}
                max={100}
                step={5}
                value={idleOpacityPct}
                disabled={disabled}
                onChange={(e) => onChange({ hudGlassIdleOpacity: Number(e.target.value) / 100 })}
                className="no-drag w-24 accent-[var(--cl-primary)]"
              />
              <span className="w-8 text-right text-[11px] tabular-nums text-[color:var(--cl-muted-foreground)]">
                {idleOpacityPct}%
              </span>
            </div>
          </div>
        </div>
      )}

      {activeStyle === 'edge' && (
        <div className="flex items-center justify-between gap-2 py-0.5">
          <span className="text-[12px] text-[color:var(--cl-foreground)]">Edge side</span>
          <div role="radiogroup" aria-label="Screen edge side" className="flex gap-1">
            {DICTATION_EDGE_SIDES.map((side) => (
              <button
                key={side}
                type="button"
                role="radio"
                aria-checked={edgeSide === side}
                disabled={disabled}
                onClick={() => onChange({ hudEdgeSide: side })}
                className={segCls(edgeSide === side)}
              >
                {EDGE_LABELS[side]}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="flex items-center justify-between gap-2 py-0.5">
        <label htmlFor="dictation-hud-display" className="text-[12px] text-[color:var(--cl-foreground)]">
          Display
        </label>
        <select
          id="dictation-hud-display"
          value={dictation.hudDisplayId ?? ''}
          disabled={disabled}
          aria-describedby={describedBy}
          onChange={(e) => onChange({ hudDisplayId: e.target.value || null })}
          className={'w-48 ' + ctl}
        >
          <option value="">Follow active window</option>
          {displayOptions.map((d) => (
            <option key={d.id} value={d.id}>
              {d.label}
            </option>
          ))}
        </select>
      </div>

      <ToggleRow label="Live preview in pill" on={dictation.livePillPreview !== false} onChange={(v) => patch({ voiceActions: { livePillPreview: v } })} disabled={managedKeys.includes('voiceActions') || disabled} describedBy={describedBy} managedChip={managed} />
      <ToggleRow label="Meeting edge dock" on={dictation.meetingEdgeDock === true} onChange={(v) => patch({ voiceActions: { meetingEdgeDock: v } })} disabled={managedKeys.includes('voiceActions') || disabled} describedBy={describedBy} managedChip={managed} />
      <ToggleRow label="Meeting notch ears" on={dictation.meetingNotchEars === true} onChange={(v) => patch({ voiceActions: { meetingNotchEars: v } })} disabled={managedKeys.includes('voiceActions') || disabled} describedBy={describedBy} managedChip={managed} />
      {!windows && (
        <ToggleRow label="Menu bar activity icon" on={dictation.menuBarActivityGlyph !== false} onChange={(v) => patch({ voiceActions: { menuBarActivityGlyph: v } })} disabled={managedKeys.includes('voiceActions') || disabled} describedBy={describedBy} managedChip={managed} />
      )}
      <ToggleRow label="Correction whisper" on={dictation.memoryWhisper !== false} onChange={(v) => patch({ voiceActions: { memoryWhisper: v } })} disabled={managedKeys.includes('voiceActions') || disabled} describedBy={describedBy} managedChip={managed} />
      <ToggleRow label="Paste recovery hint" on={dictation.pasteRecoveryHint !== false} onChange={(v) => patch({ voiceActions: { pasteRecoveryHint: v } })} disabled={managedKeys.includes('voiceActions') || disabled} describedBy={describedBy} managedChip={managed} />
    </div>
  )
}
