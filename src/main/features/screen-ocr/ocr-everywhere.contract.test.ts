import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../test-helpers/module-source'

const SCREEN_MODULES = [
  '../../screen-preprocess',
  '../../ocr-frame-host',
  '../../infra/process/ocr-frame-parent',
  './host',
  './screen-ask',
  './ocr-read',
  './engine',
  './picture-regions',
  './screen-layout',
  './constant-reader',
  './screen-check-ocr',
  './vision-fallback'
]

describe('every screen read uses on-device OCR text', () => {
  it('names no vision model in the picture and layout modules', () => {
    const pictures = readModuleSource(__dirname, './picture-regions').text
    const layout = readModuleSource(__dirname, './screen-layout').text
    expect(pictures.toLowerCase()).not.toContain('vision model')
    expect(layout.toLowerCase()).not.toContain('vision model')
    expect(layout.toLowerCase()).not.toContain('vision caption')
  })

  it('routes the background loop and the frame host through the OCR reader', () => {
    const preprocess = readModuleSource(__dirname, '../../screen-preprocess').text
    const host = readModuleSource(__dirname, '../../ocr-frame-host').text
    const ask = readModuleSource(__dirname, './screen-ask').text
    expect(preprocess).toContain('constant-reader')
    expect(preprocess).toContain('readScreen')
    expect(host).toContain('createOcrRead')
    expect(ask).toContain('delete req.image')
    expect(ask).not.toContain('image_url')
  })

  it('no screen-read module can post image bytes to a model', () => {
    for (const specifier of SCREEN_MODULES) {
      const text = readModuleSource(__dirname, specifier).text
      expect(text).not.toContain('image_url')
      expect(text).not.toContain('chat/completions')
    }
  })

  it('the capture handler returns a frame and does not call a model', () => {
    const index = readModuleSource(__dirname, '../../index').text
    const start = index.indexOf('ipcMain.handle(IPC.captureScreen')
    const end = index.indexOf('ipcMain.handle(IPC.prewarmCapture')
    const body = index.slice(start, end)
    expect(start).toBeGreaterThan(0)
    expect(body).toContain('ocrCapture.strip')
    expect(body).not.toContain('image_url')
    expect(body).not.toContain('chat/completions')
  })

  it('a pasted image is still only a payload for the on-device reader', () => {
    const ask = readModuleSource(__dirname, './screen-ask').text
    expect(ask).toContain('function imageBytes')
    expect(ask).toContain('groundScreenAsk')
    const swift = readFileSync(
      join(dirname(readModuleSource(__dirname, './host').path), '../../../../native/mac-helper/OcrEngine.swift'),
      'utf8'
    )
    expect(swift).toContain('VNRecognizeTextRequest')
  })
})
