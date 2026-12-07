import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { NavBar } from './NavBar'

vi.mock('react-router-dom', () => ({
  NavLink: ({
    to,
    children,
    className
  }: {
    to: string
    children?: unknown
    className?: string | ((state: { isActive: boolean }) => string)
  }) => (
    <a href={to} className={typeof className === 'function' ? className({ isActive: false }) : className}>
      {children as never}
    </a>
  )
}))

vi.stubGlobal('window', {})

describe('NavBar toolbar', () => {
  it('keeps Compact embed view inside a wrapping or scrolling toolbar and drops the tagline', () => {
    const html = renderToStaticMarkup(<NavBar status={null} refreshStatus={async () => null} />)
    expect(html).toContain('Compact embed view')
    expect(html).not.toContain('Your meetings, compounded')
    const at = html.indexOf('Compact embed view')
    const head = html.slice(0, at)
    expect(head.includes('overflow-x-auto') || head.includes('flex-wrap')).toBe(true)
  })
})
