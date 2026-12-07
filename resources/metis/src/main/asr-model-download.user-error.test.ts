import { describe, expect, it } from 'vitest'
import { asrModelUserError } from './asr-model-download'

describe('asr model failure text', () => {
  it('keeps a disk refusal and drops filesystem paths from other failures', () => {
    const disk = asrModelUserError(
      new Error(
        'Not enough free disk space for the high-accuracy transcription model. Needs 2.1 GB ' +
          '(1.6 GB of model files plus 0.5 GB of headroom) but only 0.2 GB is available. Free up space and try again.'
      )
    )
    expect(disk).toMatch(/Not enough free disk space/)
    expect(disk).not.toMatch(/\u2014/)

    const offline = asrModelUserError(
      new Error('connect ECONNREFUSED /Users/example/Library/Application Support/Metis/asr-models')
    )
    expect(offline).toMatch(/connection/i)
    expect(offline).not.toMatch(/\/Users|Application Support/)

    const write = asrModelUserError(new Error("ENOENT: no such file or directory, open '/Users/example/secret'"))
    expect(write).toBe('Could not save the transcription model on this computer.')
    expect(write).not.toMatch(/\/Users|secret/)
  })

  it('drops model-relative paths from stall, HTTP and digest failures', () => {
    const started = performance.now()
    for (let i = 0; i < 2000; i++) asrModelUserError(new Error('onnx/encoder.onnx: stalled mid-download'))
    const elapsed = performance.now() - started

    const stalled = asrModelUserError(new Error('onnx/encoder.onnx: stalled mid-download'))
    expect(stalled).toMatch(/connection|try again/i)
    expect(stalled).not.toMatch(/onnx|encoder|\//)

    const http = asrModelUserError(new Error('onnx/encoder.onnx: HTTP 404'))
    expect(http).toContain('HTTP 404')
    expect(http).not.toMatch(/onnx|encoder/)

    const digest = asrModelUserError(
      new Error('onnx/encoder.onnx: sha256 abcdef012345… does not match the pinned 0123456789ab…')
    )
    expect(digest).toBe('The downloaded model did not verify.')
    expect(digest).not.toMatch(/onnx|abcdef|012345/)
    expect(elapsed).toBeLessThan(50)
  })
})
