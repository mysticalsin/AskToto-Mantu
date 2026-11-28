import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../test-helpers/module-source'

const pipelineSrc = readModuleSource(__dirname, './listen-transcript-pipeline').text.replace(/\r\n/g, '\n')
const listenSrc = readModuleSource(__dirname, './listen').text.replace(/\r\n/g, '\n')

describe('listen.ts trigger seam', () => {
  it('listen.ts fires onQuestion with the classifyTurn result and consumes the run', () => {
    expect(pipelineSrc).toContain('classifyTurn(themRunRef.current)')
    expect(pipelineSrc).toMatch(
      new RegExp(
        "if \\(trigger\\) \\{\\s*themRunRef\\.current = ''\\s*" +
          "if \\(trigger\\.kind === 'question'\\) onQRef\\.current\\?\\.\\(line, trigger\\)"
      )
    )
    expect(listenSrc).toContain('onQuestion?: (line: TranscriptLine, trigger: TurnTrigger) => void')
  })
})
