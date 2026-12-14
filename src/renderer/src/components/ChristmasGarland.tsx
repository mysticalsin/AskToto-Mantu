import { useEffect, useState } from 'react'

function readChristmasThemeActive(): boolean {
  return typeof document !== 'undefined' && document.documentElement.dataset.stealthTheme === 'christmas'
}

/**
 * Festive draped pine garland ("guirlande de sapin") and glowing Christmas fairy lights
 * ("guirlande lumineuse") rendered along the top edge of the overlay bar when Hidden Mode
 * is active and Settings -> General -> Hidden mode glow is set to Christmas.
 *
 * Pure vector SVG, pointer-events: none, positioned inside the 20px stealth-glow padding
 * so it never clips into a rectangular box and never blocks clicks or typing.
 */
export function ChristmasGarland({ active }: { active: boolean }): JSX.Element | null {
  const [isChristmas, setIsChristmas] = useState<boolean>(readChristmasThemeActive)

  useEffect(() => {
    if (typeof document === 'undefined') return
    setIsChristmas(readChristmasThemeActive())
    if (typeof MutationObserver === 'undefined') return
    const mo = new MutationObserver(() => setIsChristmas(readChristmasThemeActive()))
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-stealth-theme'] })
    return () => mo.disconnect()
  }, [])

  if (!active || !isChristmas) return null

  const swags = [0, 1, 2, 3, 4, 5]
  const bulbs: ReadonlyArray<{
    x: number
    y: number
    color: 'red' | 'gold' | 'green' | 'ice' | 'warm'
    group: 'a' | 'b'
  }> = [
    { x: 42, y: 15, color: 'red', group: 'a' },
    { x: 80, y: 20, color: 'gold', group: 'b' },
    { x: 118, y: 15, color: 'green', group: 'a' },
    { x: 182, y: 15, color: 'warm', group: 'b' },
    { x: 220, y: 20, color: 'red', group: 'a' },
    { x: 258, y: 15, color: 'ice', group: 'b' },
    { x: 322, y: 15, color: 'gold', group: 'a' },
    { x: 360, y: 20, color: 'green', group: 'b' },
    { x: 398, y: 15, color: 'red', group: 'a' },
    { x: 462, y: 15, color: 'ice', group: 'b' },
    { x: 500, y: 20, color: 'gold', group: 'a' },
    { x: 538, y: 15, color: 'red', group: 'b' },
    { x: 602, y: 15, color: 'green', group: 'a' },
    { x: 640, y: 20, color: 'warm', group: 'b' },
    { x: 678, y: 15, color: 'red', group: 'a' },
    { x: 742, y: 15, color: 'gold', group: 'b' },
    { x: 780, y: 20, color: 'ice', group: 'a' },
    { x: 818, y: 15, color: 'green', group: 'b' }
  ]

  const knots = [10, 150, 290, 430, 570, 710, 850]

  return (
    <div className="xmas-garland" data-christmas-garland aria-hidden="true">
      <svg
        viewBox="0 0 860 30"
        preserveAspectRatio="none"
        className="xmas-garland__svg"
        xmlns="http://www.w3.org/2000/svg"
      >
        <defs>
          <filter id="xmas-bulb-glow" x="-120%" y="-120%" width="340%" height="340%">
            <feGaussianBlur stdDeviation="2.1" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
          <linearGradient id="xmas-pine-dark" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="var(--color-xmas-pine-deep)" />
            <stop offset="100%" stopColor="var(--color-xmas-pine)" />
          </linearGradient>
          <linearGradient id="xmas-pine-bright" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="var(--color-xmas-green)" />
            <stop offset="50%" stopColor="var(--color-xmas-emerald)" />
            <stop offset="100%" stopColor="var(--color-xmas-green)" />
          </linearGradient>
        </defs>

        {/* Draped evergreen pine garland swags ("guirlandes de sapin") */}
        {swags.map((i) => {
          const x0 = 10 + i * 140
          const xMid = x0 + 70
          const x1 = x0 + 140
          return (
            <g key={i}>
              {/* Full dark evergreen bough backing */}
              <path
                d={`M ${x0} 5 Q ${xMid} 23 ${x1} 5`}
                fill="none"
                stroke="url(#xmas-pine-dark)"
                strokeWidth="9.5"
                strokeLinecap="round"
              />
              {/* Soft tufted pine needle texture */}
              <path
                d={`M ${x0 + 4} 5 Q ${xMid} 21 ${x1 - 4} 5`}
                fill="none"
                stroke="url(#xmas-pine-bright)"
                strokeWidth="5.2"
                strokeDasharray="3 3.5"
                strokeLinecap="round"
                opacity="0.92"
              />
              {/* Delicate frosted pine tip highlights */}
              <path
                d={`M ${x0 + 10} 6 Q ${xMid} 19 ${x1 - 10} 6`}
                fill="none"
                stroke="var(--color-xmas-frost)"
                strokeWidth="1.2"
                strokeDasharray="1.5 9"
                strokeLinecap="round"
                opacity="0.55"
              />
              {/* Golden tinsel ribbon woven across the swag */}
              <path
                d={`M ${x0 + 2} 6 Q ${x0 + 36} 18 ${xMid} 13 Q ${x0 + 104} 18 ${x1 - 2} 6`}
                fill="none"
                stroke="var(--color-xmas-gold)"
                strokeWidth="1.35"
                opacity="0.72"
              />
              {/* Dark fairy-light cord hanging just under the garland */}
              <path
                d={`M ${x0 + 12} 7 Q ${xMid} 25 ${x1 - 12} 7`}
                fill="none"
                stroke="rgba(10, 18, 12, 0.72)"
                strokeWidth="1"
              />
            </g>
          )
        })}

        {/* Holly berry clusters & mini gold bows at swag knots */}
        {knots.map((x) => (
          <g key={x}>
            <circle cx={x - 2.6} cy={6.2} r={2.1} fill="var(--color-xmas-crimson)" />
            <circle cx={x + 2.6} cy={6.2} r={2.1} fill="var(--color-xmas-ruby)" />
            <circle cx={x} cy={4.2} r={2.2} fill="var(--color-xmas-red)" />
            <circle cx={x - 0.5} cy={3.6} r={0.65} fill="var(--color-xmas-frost)" opacity="0.85" />
          </g>
        ))}

        {/* Glowing Christmas fairy-light bulbs ("guirlande lumineuse") */}
        {bulbs.map((b, idx) => (
          <g key={idx} className={`xmas-bulb xmas-bulb--${b.group}`}>
            {/* Tiny socket cap */}
            <rect x={b.x - 1.5} y={b.y - 4.8} width={3} height={2.4} rx={0.6} fill="rgba(22, 34, 24, 0.95)" />
            {/* Radiant colored glass bulb */}
            <ellipse
              cx={b.x}
              cy={b.y}
              rx={3.1}
              ry={4.0}
              className={`xmas-bulb__glass xmas-bulb__glass--${b.color}`}
              filter="url(#xmas-bulb-glow)"
            />
            {/* Hot glowing filament highlight */}
            <circle cx={b.x - 0.6} cy={b.y - 1.0} r={1.0} fill="var(--color-xmas-frost)" opacity="0.92" />
          </g>
        ))}
      </svg>
    </div>
  )
}
