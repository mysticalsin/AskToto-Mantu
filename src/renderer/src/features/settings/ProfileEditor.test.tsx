import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/ipc'
import { ProfileEditor } from './ProfileEditor'

const html = renderToStaticMarkup(<ProfileEditor profile={DEFAULT_SETTINGS.profile} onChange={() => undefined} />)

describe('Settings focus: "About you" says what it is for (DESIGN.md D-4)', () => {
  it('leads with your name and says where it shows', () => {
    expect(html).toContain('Your name')
    expect(html).toContain('Shown instead of “You” in transcripts')
  })

  it('keeps the rest in a closed Sales and interview profile fold that names who reads it', () => {
    expect(html).toContain('Sales and interview profile')
    expect(html).toMatch(/<details(?![^>]*\bopen\b)[^>]*>/)
    // Custom types read it too: the prompt builder skips the profile only for General and Meeting.
    expect(html).toContain('Only the Sales, Cold call, Interview and custom meeting types read this')
    expect(html).toContain('Meeting summaries never use it.')
  })

  it('labels every field in words people see, not only placeholders', () => {
    for (const label of [
      'Your role',
      'Your company',
      'Job you are interviewing for',
      'Your background or CV',
      'Anything else Métis should know'
    ]) {
      expect(html, label).toContain(`>${label}</label>`)
    }
    expect(html).not.toContain('class="sr-only"')
  })

  it('drops the interview-prep hint that made the card read like a job application', () => {
    expect(html).not.toContain('Paste your résumé and the job post for better interview answers.')
  })
})
