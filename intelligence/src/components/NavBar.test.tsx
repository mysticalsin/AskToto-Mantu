import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { NavBar } from './NavBar'

vi.mock('react-router-dom', () => ({
  useLocation: () => ({ pathname: '/' }),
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
  it('keeps the tabs inside a wrapping toolbar and drops the tagline', () => {
    const html = renderToStaticMarkup(<NavBar status={null} refreshStatus={async () => null} />)
    expect(html).not.toContain('Your meetings, compounded')
    expect(html).toContain('flex-wrap')
    expect(html).not.toContain('Compact embed view')
  })
})
