import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FeedbackReport } from '@shared/feedback-contract'
import { AGENT_TASK_SCHEMA, approveFeedbackTicket, listFeedbackTickets } from './approve-ticket'
import { dispatchFeedbackTicketAndEmail } from './ticket-email-dispatch'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

function report(id: string, kind: FeedbackReport['kind'] = 'bug'): FeedbackReport {
  return {
    v: 1,
    reportId: id,
    kind,
    text: kind === 'feature' ? 'Add Jira ticket export' : 'Overlay did not reopen after unlock',
    createdAt: '2026-11-30T16:00:00.000Z',
    app: { version: '2.20.0', packaged: true, platform: 'darwin', arch: 'arm64', osVersion: '15.2' },
    crash: null,
    diagnostics: null,
    screenshot: null
  }
}

describe('approveFeedbackTicket & listFeedbackTickets', () => {
  it('lists pending tickets and transitions an approved ticket to approved_for_agent with an agent task file', async () => {
    const root = await mkdtemp(join(tmpdir(), 'metis-approve-ticket-'))
    dirs.push(root)
    const userDataPath = join(root, 'userData')
    const downloadsPath = join(root, 'Downloads')

    const bug = report('1234abcd-1111-4111-8111-111111111111', 'bug')
    const feat = report('9988ffee-2222-4222-8222-222222222222', 'feature')
    await dispatchFeedbackTicketAndEmail(bug, JSON.stringify(bug), {
      userDataPath,
      downloadsPath,
      openExternal: vi.fn(async () => undefined)
    })
    await dispatchFeedbackTicketAndEmail(feat, JSON.stringify(feat), {
      userDataPath,
      downloadsPath,
      openExternal: vi.fn(async () => undefined)
    })

    const listed = await listFeedbackTickets(userDataPath)
    expect(listed.map((t) => t.ticketId).sort()).toEqual(['MFB-1234ABCD', 'MFB-9988FFEE'])
    expect(listed.every((t) => t.status === 'pending_approval')).toBe(true)

    const approved = await approveFeedbackTicket({
      userDataPath,
      ticketId: 'MFB-9988FFEE',
      approvedBy: 'twalteur@amaris.com',
      now: () => new Date('2026-11-30T17:00:00.000Z')
    })

    expect(approved.ok).toBe(true)
    if (!approved.ok) return
    expect(approved.ticket.status).toBe('approved_for_agent')
    expect(approved.ticket.approvedBy).toBe('twalteur@amaris.com')
    expect(approved.ticket.approvedAt).toBe('2026-11-30T17:00:00.000Z')

    const persisted = JSON.parse(await readFile(join(userDataPath, 'feedback-tickets', 'MFB-9988FFEE.json'), 'utf8'))
    expect(persisted.status).toBe('approved_for_agent')
    expect(persisted.agentTaskPath).toBe(approved.taskPath)

    const taskFile = JSON.parse(await readFile(approved.taskPath, 'utf8'))
    expect(taskFile).toMatchObject({
      schema: AGENT_TASK_SCHEMA,
      ticketId: 'MFB-9988FFEE',
      kind: 'feature',
      mode: 'build-feature',
      targetTag: 'metis-factory',
      approvedBy: 'twalteur@amaris.com'
    })

    const brief = await readFile(approved.briefPath, 'utf8')
    expect(brief).toContain('# Agent Task: MFB-9988FFEE (build-feature)')
    expect(brief).toContain('Add Jira ticket export')
  })

  it('rejects invalid ticket IDs, path traversal attempts, invalid approvers, and unknown tickets', async () => {
    const root = await mkdtemp(join(tmpdir(), 'metis-approve-invalid-'))
    dirs.push(root)

    await expect(
      approveFeedbackTicket({ userDataPath: root, ticketId: '../etc/passwd', approvedBy: 'twalteur@amaris.com' })
    ).resolves.toMatchObject({ ok: false })

    await expect(
      approveFeedbackTicket({ userDataPath: root, ticketId: 'MFB-1234ABCD', approvedBy: 'not-an-email' })
    ).resolves.toMatchObject({ ok: false })

    await expect(
      approveFeedbackTicket({
        userDataPath: root,
        ticketId: 'MFB-1234ABCD',
        approvedBy: 'twalteur@amaris.com, tberbessou@mantu.com'
      })
    ).resolves.toMatchObject({ ok: false })

    await expect(
      approveFeedbackTicket({ userDataPath: root, ticketId: 'MFB-1234ABCD', approvedBy: 'twalteur@amaris.com' })
    ).resolves.toMatchObject({ ok: false })
  })
})
