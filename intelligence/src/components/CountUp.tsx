import { useEffect, useRef } from 'react'
import { animate } from 'framer-motion'

interface Props {
  value: number
  decimals?: number
  suffix?: string
  className?: string
}

function formatValue(value: number, decimals: number, suffix: string): string {
  if (!Number.isFinite(value)) return '—'
  return `${value.toFixed(decimals)}${suffix}`
}

export function CountUp({ value, decimals = 0, suffix = '', className }: Props) {
  const ref = useRef<HTMLSpanElement>(null)
  const lastRef = useRef(Number.isFinite(value) ? value : 0)
  const initialText = formatValue(value, decimals, suffix)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (!Number.isFinite(value)) {
      el.textContent = '—'
      return
    }
    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (reducedMotion) {
      el.textContent = formatValue(value, decimals, suffix)
      lastRef.current = value
      return
    }
    const from = lastRef.current
    const controls = animate(from, value, {
      duration: 0.9,
      ease: 'easeOut',
      onUpdate(v) {
        el.textContent = `${v.toFixed(decimals)}${suffix}`
        lastRef.current = v
      }
    })
    return () => controls.stop()
  }, [value, decimals, suffix])

  return (
    <span ref={ref} className={className}>
      {initialText}
    </span>
  )
}
