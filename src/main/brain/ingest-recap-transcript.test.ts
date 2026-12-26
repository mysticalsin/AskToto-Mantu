import { describe, expect, it } from 'vitest'
import type { AskStart } from '@shared/ipc'
import { userText } from '../llm/shared'
import { readModuleSource } from '../../test-helpers/module-source'

describe('brain cloud/CLI extraction transcript forwarding', () => {
  it('includes the transcript body in userText for recap requests even when only prompt or transcript is set', () => {
    const sample = 'Meeting transcript (file: acme.md): Claire Moreau discussed Acme Grid AI Copilot.'
    const fromTranscript = userText({
      id: 'b-1',
      mode: 'recap',
      prompt: sample,
      transcript: sample,
      history: []
    } as AskStart)
    const fromPromptFallback = userText({
      id: 'b-2',
      mode: 'recap',
      prompt: sample,
      history: []
    } as AskStart)
    expect(fromTranscript).toContain('Acme Grid AI Copilot')
    expect(fromPromptFallback).toContain('Acme Grid AI Copilot')
  })

  it('passes transcript: userText in ingest.ts runCompletionOnce for non-local recap extractions', () => {
    const src = readModuleSource(__dirname, './ingest').text
    expect(src).toMatch(/mode:\s*'recap',\s*prompt:\s*userText,\s*transcript:\s*userText/)
  })
})
