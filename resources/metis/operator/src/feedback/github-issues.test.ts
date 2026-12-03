import { describe, expect, it, vi } from 'vitest'
import { buildGitHubIssuePayload, createGitHubIssue, githubIssueConfig } from './github-issues'

describe('centralized GitHub Issues feedback bridge', () => {
  const report = {
    id: 'rep-20261203-001',
    appVersion: '2.20.0',
    platform: 'win32',
    arch: 'x64',
    osVersion: '10.0.22631'
  }

  it('validates config strictly and rejects invalid owner/repo/url', () => {
    expect(
      githubIssueConfig({
        GITHUB_ISSUES_OWNER: 'mysticalsin',
        GITHUB_ISSUES_REPO: 'AskToto-Mantu',
        GITHUB_ISSUES_TOKEN: 'ghp_example_token',
        OPERATOR_PUBLIC_URL: 'https://operator.mantu.example'
      })
    ).toEqual({
      owner: 'mysticalsin',
      repo: 'AskToto-Mantu',
      token: 'ghp_example_token',
      factoryLabel: 'agent-ready',
      publicUrl: 'https://operator.mantu.example'
    })

    expect(
      githubIssueConfig({
        GITHUB_ISSUES_OWNER: '../evil',
        GITHUB_ISSUES_REPO: 'AskToto-Mantu',
        GITHUB_ISSUES_TOKEN: 'tok',
        OPERATOR_PUBLIC_URL: 'https://operator.mantu.example'
      })
    ).toBeNull()

    expect(
      githubIssueConfig({
        GITHUB_ISSUES_OWNER: 'mysticalsin',
        GITHUB_ISSUES_REPO: 'AskToto-Mantu',
        GITHUB_ISSUES_TOKEN: 'tok',
        OPERATOR_PUBLIC_URL: 'http://insecure.example'
      })
    ).toBeNull()
  })

  it('builds structured agent-ready payloads with platform, severity, and JSON intake metadata', () => {
    const cfg = githubIssueConfig({
      GITHUB_ISSUES_OWNER: 'mysticalsin',
      GITHUB_ISSUES_REPO: 'AskToto-Mantu',
      GITHUB_ISSUES_TOKEN: 'tok',
      OPERATOR_PUBLIC_URL: 'https://operator.mantu.example'
    })!
    const payload = buildGitHubIssuePayload(
      report,
      {
        type: 'bug',
        title: 'Mic unavailable after Bluetooth switch',
        description: 'Audio stops when switching AirPods.',
        severity: 2,
        factory: true
      },
      cfg
    )
    expect(payload.title).toBe('[Bug] Mic unavailable after Bluetooth switch')
    expect(payload.labels).toEqual(
      expect.arrayContaining(['metis-feedback', 'bug', 'platform:win', 'severity:p2', 'agent-ready', 'metis-factory'])
    )
    expect(payload.body).toContain('"schema": "metis.ticket.v1"')
    expect(payload.body).toContain('"mode": "fix-bug"')
    expect(payload.body).toContain('https://operator.mantu.example/#feedback/rep-20261203-001')
  })

  it('posts exclusively to api.github.com and returns the created issue number and URL', async () => {
    const cfg = githubIssueConfig({
      GITHUB_ISSUES_OWNER: 'mysticalsin',
      GITHUB_ISSUES_REPO: 'AskToto-Mantu',
      GITHUB_ISSUES_TOKEN: 'ghp_secret',
      OPERATOR_PUBLIC_URL: 'https://operator.mantu.example'
    })!
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          number: 701,
          html_url: 'https://github.com/mysticalsin/AskToto-Mantu/issues/701'
        }),
        { status: 201 }
      )
    )
    const res = await createGitHubIssue({
      report,
      input: { type: 'feature', title: 'Auto-join Zoom calls', description: 'Join like Demodesk.', severity: 3, factory: true },
      cfg,
      fetchImpl: fetchMock
    })
    expect(res).toEqual({
      ok: true,
      id: 701,
      url: 'https://github.com/mysticalsin/AskToto-Mantu/issues/701'
    })
    expect(fetchMock.mock.calls[0]![0]).toBe('https://api.github.com/repos/mysticalsin/AskToto-Mantu/issues')
  })
})
