import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Copilot } from './Copilot'

const copilotSrc = readFileSync(join(__dirname, 'Copilot.tsx'), 'utf8')

const suggestion = {
  id: 'synthetic-card',
  text: 'Synthetic answer for the copy control.',
  streaming: false,
  error: null,
  prompt: ''
}

describe('Copilot copy control', () => {
  it('does not swallow a failed clipboard write', () => {
    expect(copilotSrc).not.toMatch(/\.catch\(\(\) => \{\}\)/)
    expect(copilotSrc).toMatch(/resolveCopilotCopy\(/)
    expect(copilotSrc).toMatch(/<CopilotCopyControl/)
  })

  it('the empty prompt names Listen instead of a bare icon', () => {
    const html = renderToStaticMarkup(
      <Copilot
        lines={[]}
        suggestion={null}
        mode="general"
        listening={false}
        loading={false}
        loadingPct={null}
        error={null}
        showTranscript={false}
        audioSource="both"
        deviceCounts={{ input: 1, output: 1 }}
        onEnd={() => undefined}
      />
    )
    expect(html).toContain('Start listening in the toolbar')
    expect(html).not.toContain('Press the <')
  })

  it('does not tell you to start listening before the device list is read', () => {
    const html = renderToStaticMarkup(
      <Copilot
        lines={[]}
        suggestion={null}
        mode="general"
        listening={false}
        loading={false}
        loadingPct={null}
        error={null}
        showTranscript={false}
        deviceCounts={null}
        onEnd={() => undefined}
      />
    )
    expect(html).toContain('Checking whether a microphone or speaker is connected.')
    expect(html).not.toContain('Start listening')
  })

  it('does not tell you to start listening when this computer has no audio devices', () => {
    const html = renderToStaticMarkup(
      <Copilot
        lines={[]}
        suggestion={null}
        mode="general"
        listening={false}
        loading={false}
        loadingPct={null}
        error={null}
        showTranscript={false}
        audioSource="both"
        deviceCounts={{ input: 0, output: 0 }}
        onEnd={() => undefined}
      />
    )
    expect(html).toContain('No microphone or speaker was found.')
    expect(html).not.toContain('Start listening')
  })

  it('an idle card does not claim the text was copied', () => {
    const html = renderToStaticMarkup(
      <Copilot
        lines={[]}
        suggestion={suggestion}
        mode="general"
        listening={false}
        loading={false}
        loadingPct={null}
        error={null}
        showTranscript={false}
        onEnd={() => undefined}
      />
    )
    expect(html).toContain('Copy suggestion')
    expect(html).not.toContain('>Copied<')
    expect(html).not.toContain('Copy failed')
  })

  it('property: success shows Copied and a rejected write shows a brief non-blocking failure', async () => {
    const { CopilotCopyControl, resolveCopilotCopy } = await import('./CopilotCopyControl')
    const samples = [
      ' ',
      'Synthetic answer',
      'Ready?',
      'Line one\n\n- item\n- item',
      'x'.repeat(600),
      '¿Cual es el precio?'
    ]
    let built = ''
    for (let n = 1; n <= 12; n++) {
      built += 'abc '[n % 4]
      samples.push(built)
    }

    for (const text of samples) {
      const writes: string[] = []
      const ok = await resolveCopilotCopy(text, {
        writeText: async (value: string) => {
          writes.push(value)
        }
      })
      expect(ok.blocks, text).toBe(false)
      expect(ok.feedback, text).toBe('copied')
      expect(ok.label, text).toBe('Copied')
      expect(ok.ms, text).toBeGreaterThan(0)
      expect(ok.ms, text).toBeLessThanOrEqual(2000)
      expect(writes, text).toEqual([text])

      const denied = await resolveCopilotCopy(text, {
        writeText: async () => {
          throw new Error('denied')
        }
      })
      expect(denied.blocks, text).toBe(false)
      expect(denied.feedback, text).toBe('failed')
      expect(denied.label, text).toBe('Copy failed')
      expect(denied.label, text).not.toBe('Copied')
      expect(denied.ms, text).toBeGreaterThan(0)
      expect(denied.ms, text).toBeLessThanOrEqual(2000)
    }

    for (const empty of ['', null, undefined]) {
      const writes: string[] = []
      const idle = await resolveCopilotCopy(empty, {
        writeText: async (value: string) => {
          writes.push(value)
        }
      })
      expect(idle).toEqual({ feedback: 'idle', label: 'Copy suggestion', blocks: false, ms: 0 })
      expect(writes).toEqual([])
    }

    const thrown = await resolveCopilotCopy('Synthetic answer', {
      writeText: async () => {
        throw 'denied'
      }
    })
    expect(thrown.feedback).toBe('failed')
    expect(thrown.blocks).toBe(false)

    const copiedHtml = renderToStaticMarkup(<CopilotCopyControl feedback="copied" onClick={() => undefined} />)
    const failedHtml = renderToStaticMarkup(<CopilotCopyControl feedback="failed" onClick={() => undefined} />)
    const idleHtml = renderToStaticMarkup(<CopilotCopyControl feedback="idle" onClick={() => undefined} />)
    expect(copiedHtml).toContain('Copied')
    expect(copiedHtml).not.toContain('Copy failed')
    expect(failedHtml).toContain('Copy failed')
    expect(failedHtml).not.toContain('role="alert"')
    expect(failedHtml).not.toContain('role="dialog"')
    expect(idleHtml).toContain('Copy suggestion')
    expect(idleHtml).not.toContain('Copied')
  })
})
