import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../test-helpers/module-source'

describe('Bar has no New meeting prop', () => {
  it('does not declare onNewMeeting, and Review still offers New meeting', () => {
    const bar = readModuleSource(__dirname, './Bar').text
    const app = readModuleSource(__dirname, '../App').text
    const shell = readModuleSource(__dirname, '../features/bar/BarContainer').text
    const demo = readModuleSource(__dirname, './OnboardingDemoScene').text
    const review = readModuleSource(__dirname, './Review').text
    expect(bar).not.toMatch(/\bonNewMeeting\b/)
    expect(app).not.toMatch(/\bonNewMeeting\b/)
    expect(shell).not.toMatch(/\bonNewMeeting\b/)
    expect(demo).not.toMatch(/\bonNewMeeting\b/)
    expect(review).toMatch(
      /if \(await guardRecapEditNavigation\(\)\) onDone\(\)[\s\S]{0,240}'Back to history' : 'New meeting'/
    )
    expect(app).toMatch(/onDone=\{\s*pm[\s\S]{0,220}: reset\s*\}/)
  })
})
