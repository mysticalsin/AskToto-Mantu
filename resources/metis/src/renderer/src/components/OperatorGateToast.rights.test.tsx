import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { LISTEN_RIGHTS_MSG } from '../lib/listen-preflight'

vi.mock('./CaptureRightRow', () => ({
  useCaptureRights: () => ({ rows: [], busyKind: null, fix: vi.fn(), helpFor: () => null }),
  CaptureRightRowView: () => null
}))
vi.mock('../lib/keys', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/keys')>()
  return { ...actual, isWindows: false }
})

import { OperatorGateToast, RightsToastClose } from './OperatorGateToast'

describe('the Listen rights toast can be withdrawn', () => {
  it('shows a close button on the rights message only', () => {
    const rights = renderToStaticMarkup(<OperatorGateToast message={LISTEN_RIGHTS_MSG} onDismiss={() => undefined} />)
    expect(rights).toContain('aria-label="Close"')
    const other = renderToStaticMarkup(<OperatorGateToast message="Not on this plan." onDismiss={() => undefined} />)
    expect(other).not.toContain('aria-label="Close"')
  })

  it('the close button dismisses the notice (which forgets the remembered start)', () => {
    const onDismiss = vi.fn()
    const button = RightsToastClose({ onDismiss })
    expect(button.type).toBe('button')
    button.props.onClick()
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })
})
