import { describe, expect, it } from 'vitest'
import {
  DEFAULT_FEEDBACK_EMAIL_CSV,
  DEFAULT_FEEDBACK_RECIPIENTS,
  parseFeedbackRecipients
} from './feedback-recipients'

describe('feedback recipients', () => {
  it('defines canonical recipients for Tony Walteur and Thomas Berbessou', () => {
    expect(DEFAULT_FEEDBACK_RECIPIENTS).toEqual(['twalteur@amaris.com', 'tberbessou@mantu.com'])
    expect(DEFAULT_FEEDBACK_EMAIL_CSV).toBe('twalteur@amaris.com,tberbessou@mantu.com')
  })

  it('defaults when raw is null, undefined, or blank', () => {
    expect(parseFeedbackRecipients()).toEqual(['twalteur@amaris.com', 'tberbessou@mantu.com'])
    expect(parseFeedbackRecipients(null)).toEqual(['twalteur@amaris.com', 'tberbessou@mantu.com'])
    expect(parseFeedbackRecipients('')).toEqual(['twalteur@amaris.com', 'tberbessou@mantu.com'])
    expect(parseFeedbackRecipients('   \t  ')).toEqual(['twalteur@amaris.com', 'tberbessou@mantu.com'])
  })

  it('parses comma- and semicolon-separated valid addresses and deduplicates case-insensitively', () => {
    expect(parseFeedbackRecipients('qa@example.com')).toEqual(['qa@example.com'])
    expect(parseFeedbackRecipients('  a@mantu.com , b@amaris.com ; A@MANTU.COM ')).toEqual([
      'a@mantu.com',
      'b@amaris.com'
    ])
  })

  it('returns an empty list on malformed, injected, or newline-bearing non-empty input', () => {
    expect(parseFeedbackRecipients('not-an-email')).toEqual([])
    expect(parseFeedbackRecipients('owner@example.test\nBcc: evil@example.test')).toEqual([])
    expect(parseFeedbackRecipients('owner@example.test\r\nSubject: hi')).toEqual([])
    expect(parseFeedbackRecipients('qa@example.com\n')).toEqual([])
    expect(parseFeedbackRecipients('a@b.com"><script>alert(1)</script>')).toEqual([])
    expect(parseFeedbackRecipients('ok@mantu.com, bad-address')).toEqual([])
    expect(parseFeedbackRecipients('ok@mantu.com,')).toEqual([])
    expect(parseFeedbackRecipients('ok@mantu.com?subject=evil')).toEqual([])
    expect(parseFeedbackRecipients('a b@mantu.com')).toEqual([])
  })
})
