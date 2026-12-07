/**
 * Official Mantu Group vector brand mark (published artwork from mantu-mark.svg, 424x424 square).
 *
 * Shared between Worker SSR, browser SPA, and the /assets/mantu-mark.svg favicon route.
 * Zero inline `style=` attributes: fill color is controlled by CSS tokens in operator/src/spa/css.ts.
 */

const MANTU_MARK_PATHS = [
  {
    opacity: '0.85',
    d: 'M331.479 310.173C318.663 310.173 306.496 302.576 301.246 289.962L246.905 159.403C239.933 142.651 247.809 123.376 264.492 116.375C281.175 109.374 300.371 117.282 307.343 134.034L361.655 264.593C368.628 281.345 360.752 300.62 344.069 307.621C339.947 309.351 335.657 310.173 331.45 310.173'
  },
  {
    opacity: '0.75',
    d: 'M211.953 310.176C207.013 310.176 202.016 309.042 197.302 306.689C181.127 298.554 174.578 278.797 182.68 262.555L247.804 131.997C255.905 115.755 275.581 109.178 291.756 117.314C307.931 125.449 314.48 145.205 306.378 161.447L241.254 292.006C235.524 303.514 223.95 310.176 211.953 310.176Z'
  },
  {
    opacity: '0.55',
    d: 'M212.083 310.176C200.085 310.176 188.512 303.514 182.781 292.006L117.657 161.447C109.556 145.205 116.105 125.449 132.28 117.314C148.455 109.178 168.13 115.755 176.232 131.997L241.356 262.555C249.458 278.797 242.908 298.554 226.733 306.689C222.019 309.07 217.023 310.176 212.083 310.176Z'
  },
  {
    opacity: '0.38',
    d: 'M92.5614 310.173C88.3553 310.173 84.0645 309.351 79.9431 307.621C63.2599 300.62 55.3558 281.345 62.3566 264.593L116.669 134.034C123.641 117.282 142.837 109.374 159.52 116.375C176.203 123.376 184.107 142.651 177.107 159.403L122.794 289.962C117.544 302.576 105.377 310.173 92.5614 310.173Z'
  }
] as const

/** Standalone published Mantu vector SVG document served on /assets/mantu-mark.svg for favicons. */
export const MANTU_MARK_SVG_DOC = `<svg width="424" height="424" viewBox="0 0 424 424" fill="none" xmlns="http://www.w3.org/2000/svg">${MANTU_MARK_PATHS.map(
  (p) => `<path opacity="${p.opacity}" d="${p.d}" fill="#7F00DA"/>`
).join('')}</svg>`

/** Inline Mantu vector mark preserving exact 1:1 square aspect ratio across light and dark surfaces. */
export function mantuMarkSvg(opts: {
  className?: string
  tone?: 'brand' | 'watermark'
  label?: string
} = {}): string {
  const cls = [opts.className ?? 'mantu-mark-svg', opts.tone === 'watermark' ? 'mantu-mark-watermark' : '']
    .filter(Boolean)
    .join(' ')
  const a11y = opts.label ? ` role="img" aria-label="${opts.label}"` : ' aria-hidden="true"'
  const paths = MANTU_MARK_PATHS.map(
    (p) => `<path class="mantu-petal" opacity="${p.opacity}" d="${p.d}"/>`
  ).join('')
  return `<svg class="${cls}" viewBox="0 0 424 424" preserveAspectRatio="xMidYMid meet" fill="none"${a11y}>${paths}</svg>`
}
