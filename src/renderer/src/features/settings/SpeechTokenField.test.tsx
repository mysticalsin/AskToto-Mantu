import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

type Field = {
  SpeechTokenField: (props: { saved: boolean; onChanged: () => void }) => JSX.Element
  saveSpeechToken: (token: string) => Promise<string | null>
}
// Loaded by path so this file still typechecks before the module exists.
const path = './SpeechTokenField'
const load = async (): Promise<Field> => (await import(/* @vite-ignore */ path)) as Field

describe('the cloud speech token field', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('offers Remove only when a token is saved', async () => {
    const { SpeechTokenField } = await load()
    expect(renderToStaticMarkup(<SpeechTokenField saved onChanged={() => {}} />)).toContain('>Remove<')
    expect(renderToStaticMarkup(<SpeechTokenField saved={false} onChanged={() => {}} />)).not.toContain('>Remove<')
  })

  it('reports a token that was not saved, whether the save throws or is refused', async () => {
    const { saveSpeechToken } = await load()
    const setApiKey = vi.fn().mockResolvedValueOnce({ hasKeys: { cloudflare: true } })
    vi.stubGlobal('window', { toto: { setApiKey } })
    expect(await saveSpeechToken('acme-token')).toBeNull()
    setApiKey.mockResolvedValueOnce({ hasKeys: {} })
    expect(await saveSpeechToken('acme-token')).toMatch(/not saved/)
    setApiKey.mockRejectedValueOnce(new Error('keystore'))
    expect(await saveSpeechToken('acme-token')).toMatch(/not saved/)
  })
})
