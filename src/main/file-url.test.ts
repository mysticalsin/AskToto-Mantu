import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { sameFileDocument } from './file-url'
import { decoderSenderDenial } from './ipc/sender-auth'

// Found by the packaged ASR gate on Windows (2026-11-12): Node's pathToFileURL encodes "~" as "%7E", Chromium keeps
// "~". Any install or temp path with an 8.3 short name (C:\Users\LONGNA~1\...) then failed the decoder and
// Intelligence sender checks, which compared the two URL strings.
describe('sameFileDocument', () => {
  const nodeUrl = 'file:///C:/Users/DCIOAR%7E1/AppData/Local/Temp/app/resources/app.asar/out/renderer/decoder.html'
  const chromiumUrl = 'file:///C:/Users/DCIOAR~1/AppData/Local/Temp/app/resources/app.asar/out/renderer/decoder.html'

  it('treats the same file as the same document whatever the percent-encoding', () => {
    expect(sameFileDocument(chromiumUrl, nodeUrl)).toBe(true)
    expect(sameFileDocument(nodeUrl, chromiumUrl)).toBe(true)
  })

  it('matches a URL built by pathToFileURL for a path with a short-name segment', () => {
    if (process.platform !== 'win32') return
    const built = pathToFileURL('C:\\Users\\DCIOAR~1\\app\\decoder.html').href
    expect(built).toContain('%7E')
    expect(sameFileDocument('file:///C:/Users/DCIOAR~1/app/decoder.html', built)).toBe(true)
  })

  it('still refuses a different file', () => {
    expect(sameFileDocument(chromiumUrl.replace('decoder.html', 'index.html'), nodeUrl)).toBe(false)
    expect(sameFileDocument('file:///C:/Users/OTHER~1/app/decoder.html', nodeUrl)).toBe(false)
  })

  it('ignores neither query nor hash: a document with extra state is not the expected one', () => {
    expect(sameFileDocument(`${chromiumUrl}?x=1`, nodeUrl)).toBe(false)
    expect(sameFileDocument(`${chromiumUrl}#a`, nodeUrl)).toBe(false)
  })

  it('compares non-file URLs exactly and never throws on garbage', () => {
    expect(sameFileDocument('http://localhost:5173/decoder.html', 'http://localhost:5173/decoder.html')).toBe(true)
    expect(sameFileDocument('http://localhost:5173/decoder.html', 'http://localhost:5174/decoder.html')).toBe(false)
    expect(sameFileDocument('not a url', nodeUrl)).toBe(false)
    expect(sameFileDocument('', '')).toBe(false)
  })
})

describe('stripQueryAndHash', () => {
  it('drops hash routes and queries so a routed dashboard still matches its document', async () => {
    const { stripQueryAndHash } = await import('./file-url')
    const doc = 'file:///C:/Users/DCIOAR%7E1/app/intelligence/index.html'
    const routed = 'file:///C:/Users/DCIOAR~1/app/intelligence/index.html?x=1#/deals/acme'
    expect(sameFileDocument(stripQueryAndHash(routed), doc)).toBe(true)
    expect(stripQueryAndHash('not a url')).toBe('not a url')
  })
})

// Found again by a local test of the packaged WebCodecs import (2026-12-15): the invoke-side decoder check
// (decoderSenderDenial) still compared strings, so every decoded chunk was refused from a ~ install path.
describe('decoderSenderDenial', () => {
  const expectedUrl = pathToFileURL('C:\\Users\\DCIOAR~1\\app\\decoder.html').href
  const top = (url: string) => ({ parent: null, url })

  it('accepts the decoder frame whatever the percent-encoding of ~', () => {
    const frame = top('file:///C:/Users/DCIOAR~1/app/decoder.html')
    expect(decoderSenderDenial({ decoderReady: true, sameSender: true, frame, expectedUrl: 'file:///C:/Users/DCIOAR%7E1/app/decoder.html' })).toBeNull()
    if (process.platform === 'win32') expect(decoderSenderDenial({ decoderReady: true, sameSender: true, frame, expectedUrl })).toBeNull()
  })

  it('still refuses another document or a subframe', () => {
    const expected = 'file:///C:/Users/DCIOAR%7E1/app/decoder.html'
    expect(decoderSenderDenial({ decoderReady: true, sameSender: true, frame: top('file:///C:/Users/DCIOAR~1/app/index.html'), expectedUrl: expected })).toBe('frame')
    expect(decoderSenderDenial({ decoderReady: true, sameSender: true, frame: { parent: {}, url: 'file:///C:/Users/DCIOAR~1/app/decoder.html' }, expectedUrl: expected })).toBe('frame')
  })
})
