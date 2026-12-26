import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SPEECH_PACK_COMPONENTS } from '../src/main/features/components/speech-pack/manifest'
import { appCode } from './lib/app-code'
import { LOCAL_MODEL_ID } from './local-model-assets.mjs'

const REPO = join(__dirname, '..')
const read = (file: string): string => readFileSync(join(REPO, file), 'utf8')
const notices = read('THIRD_PARTY_NOTICES.md')

/** The models named in code as `owner/name`: in a web address, or in the `repo` or `id` of a table. */
const modelsIn = (code: string): string[] =>
  [...code.matchAll(/(?:huggingface\.co\/|\b(?:repo|id): ')([\w.-]+\/[\w.-]+)/g)].map((match) => match[1].toLowerCase())

describe('third-party notices name the models the app carries or downloads', () => {
  it('names the packaged local model as its licence requires', () => {
    expect(LOCAL_MODEL_ID).toBe('superwhisper-s1-mini')
    // The licence has an additional term: this exact name and capitalisation.
    expect(notices).toContain('"S1-mini" by "Superwhisper"')
    expect(notices).not.toContain('Qwen3.5')
  })

  it.each(['CAM++', 'pyannote segmentation 3.0', 'Cohere Transcribe 2.0 Nano'])('lists %s', (model) => {
    expect(notices).toContain(model)
  })

  it('finds a model in an address, in a repo field and in an id field', () => {
    const code =
      "a('https://huggingface.co/one/Model-A/resolve/x'), { repo: 'two/model.b' }, { id: 'three/c' }, { id: 'local' }"
    expect(modelsIn(code)).toEqual(['one/model-a', 'two/model.b', 'three/c'])
  })

  it('names every model in the code, in a section that gives a licence', () => {
    const licensed = notices
      .split(/^### /m)
      .filter((section) => section.includes('**License**: '))
      .join('')
      .toLowerCase()
    // The speech packs put their address together from parts, so it is read from the table itself.
    const packs = SPEECH_PACK_COMPONENTS.flatMap((pack) => modelsIn(JSON.stringify(pack.source)))
    const models = new Set([...packs, ...appCode(REPO).flatMap((file) => modelsIn(read(file)))])
    expect(models.size).toBeGreaterThan(10)
    expect([...models].filter((model) => !licensed.includes(`\`${model}\``))).toEqual([])
  })
})
