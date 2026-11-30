import { expect, it } from 'vitest'
import { agreedBeforeSend, read } from '../../test-helpers/meeting-send-agree-gate'

it('import-recap', () => {
  const src = read('src/main/import-recap.ts')
  const at = src.indexOf('export async function runImportedRecap(')
  expect(at).toBeGreaterThan(0)
  const body = src.slice(at)
  expect(body.includes('runTranscriptCompletion(')).toBe(true)
  expect(agreedBeforeSend(body, 'runTranscriptCompletion(')).toBe(true)
})
