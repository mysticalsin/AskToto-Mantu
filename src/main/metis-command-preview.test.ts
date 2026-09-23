import { describe, expect, it } from 'vitest'

describe('main-authored command preview', () => {
  it('names the exact Notes target before approval on both supported platforms', async () => {
    const { metisCommandPreview } = await import('./metis-command-preview')
    const request = { id: 'desktop.open_notes' as const, args: {} }

    expect(metisCommandPreview(request, 'darwin')).toEqual({ action: 'Open Notes', target: 'Apple Notes' })
    expect(metisCommandPreview(request, 'win32')).toEqual({ action: 'Open Notes', target: 'Windows Notepad' })
  })

  it('does not offer approval text for unimplemented actions or platforms', async () => {
    const { metisCommandPreview } = await import('./metis-command-preview')

    expect(metisCommandPreview({ id: 'desktop.open_arc', args: {} }, 'darwin')).toBeNull()
    expect(metisCommandPreview({ id: 'desktop.open_notes', args: {} }, 'linux')).toBeNull()
  })
})
