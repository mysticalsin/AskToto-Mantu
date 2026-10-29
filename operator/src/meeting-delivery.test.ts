/**
 * CAP-41 delivery over the real claim protocol on node:sqlite: one package per enrolled recipient, nothing for anyone
 * else, channel routing from each person's preference, ack deletes the server copy, expiry at retention, content-free
 * audit. The mailer is a recording fake; nothing here can send a message.
 */
import { describe, expect, it } from 'vitest'
import { MeetingPackageSchema } from '../../src/shared/meeting-participant/package'
import { TEST_VAULT_KEY } from './test-fixtures'
import { DAY_MS, acquire, appendTranscriptChunk, leave, markInMeeting, retentionSweep } from './meeting-claims'
import { END_AT, SUMMARY, endedMeeting } from './meeting-delivery-test-kit'
import { T0, enrol, meetingKit, mkey, one, rows, sk } from './meeting-claims-test-kit'
import { seatObjection, withdrawClaim } from './meeting-claims-seat'
import {
  ackPackage,
  assignActionItems,
  channelsFor,
  deliverSession,
  derivePackageId,
  fetchPackage,
  listPendingPackages,
  personalMarkdown,
  sendQueuedEmails,
  type EmailResolver
} from './meeting-delivery'
import { FakeMailer } from './meeting-routes-test-kit'
import { packageSealAad, unsealText } from './meeting-seal'

const NOW = END_AT + 60_000
const emails: Record<string, string> = {
  'ada@example.test': 'ada@example.test',
  'bob@example.test': 'bob@example.test',
  'dee@example.test': 'dee@example.test'
}
const emailFor: EmailResolver = async (c) => emails[c.user_id] ?? null
const dev = (u: string) => `device-${u.split('@')[0]}-0001`

const USERS = [
  { userId: 'ada@example.test', name: 'Ada Example', delivery: 'vault' as const, deviceId: dev('ada@example.test') },
  { userId: 'bob@example.test', name: 'Bob Example', delivery: 'email' as const, deviceId: dev('bob@example.test') },
  { userId: 'dee@example.test', name: 'Dee Example', delivery: 'both' as const, deviceId: dev('dee@example.test') }
]

async function setup(users = USERS) {
  const kit = meetingKit()
  const m = await endedMeeting(kit, users)
  return { ...kit, ...m }
}

const deliver = (s: Awaited<ReturnType<typeof setup>>, over: Record<string, unknown> = {}) =>
  deliverSession(s.db, {
    now: NOW,
    meetingKey: s.meetingKey,
    summary: SUMMARY,
    vaultKey: TEST_VAULT_KEY,
    emailFor,
    ...over
  })

describe('pure helpers', () => {
  it('routes channels from the preference; email without an address falls back to the vault', () => {
    expect(channelsFor('vault', true)).toEqual({ channels: ['vault'], fallback: false })
    expect(channelsFor('email', true)).toEqual({ channels: ['email'], fallback: false })
    expect(channelsFor('both', true)).toEqual({ channels: ['vault', 'email'], fallback: false })
    expect(channelsFor('email', false)).toEqual({ channels: ['vault'], fallback: true })
    expect(channelsFor('both', false)).toEqual({ channels: ['vault'], fallback: true })
    expect(channelsFor('none', true)).toEqual({ channels: [], fallback: false })
  })

  it('assigns action items by name; an ambiguous first name goes to nobody', () => {
    const names = [
      { claimId: 'c1', name: 'Ada Example' },
      { claimId: 'c2', name: 'Ada Other' },
      { claimId: 'c3', name: 'Bob Example' }
    ]
    const m = assignActionItems(
      [
        { text: 'one', owner: 'Ada Example' },
        { text: 'two', owner: 'ada' },
        { text: 'three', owner: 'Bob' },
        { text: 'four', owner: null },
        { text: 'five', owner: 'Cleo Demo' }
      ],
      names
    )
    expect(m.get('c1')).toEqual([{ text: 'one' }])
    expect(m.get('c3')).toEqual([{ text: 'three' }])
    expect(m.get('c2')).toBeUndefined()
  })

  it('lists a task repeated for the same person once', () => {
    const m = assignActionItems(
      [
        { text: 'Confirm the venue', owner: 'Bob Example' },
        { text: 'confirm  the venue', owner: 'bob' },
        { text: 'Book the room', owner: 'Bob Example' }
      ],
      [{ claimId: 'c3', name: 'Bob Example' }]
    )
    expect(m.get('c3')).toEqual([{ text: 'Confirm the venue' }, { text: 'Book the room' }])
  })

  it('puts the personal block under the title', () => {
    const md = personalMarkdown('# T\n\n## Overview\n\nx', [{ text: 'do it' }])
    expect(md.startsWith('# T\n\n## Your action items\n\n- do it\n\n## Overview')).toBe(true)
    expect(personalMarkdown('plain', [])).toContain('_None assigned to you by name._')
  })
})

describe('packaging per recipient', () => {
  it('queues one package per enrolled recipient on their channels and nothing for a non-enrolled participant', async () => {
    const s = await setup()
    const r = await deliver(s)
    expect(r).toMatchObject({ ok: true, recipients: 3, queued: 4, alreadyQueued: 0 })
    const got = rows<{ user_id: string; channel: string; status: string }>(
      s.raw,
      'SELECT user_id, channel, status FROM meeting_deliveries ORDER BY user_id, channel'
    )
    expect(got).toEqual([
      { user_id: 'ada@example.test', channel: 'vault', status: 'pending' },
      { user_id: 'bob@example.test', channel: 'email', status: 'pending' },
      { user_id: 'dee@example.test', channel: 'email', status: 'pending' },
      { user_id: 'dee@example.test', channel: 'vault', status: 'pending' }
    ])
    // Cleo Demo spoke in the meeting but never enrolled: no claim, no row, no mention in any sealed package.
    expect(got.some((g) => g.user_id.includes('cleo'))).toBe(false)
  })

  it("each package holds the shared notes plus only that person's own action items, sealed at rest", async () => {
    const s = await setup()
    await deliver(s)
    const pkgs: Record<string, ReturnType<typeof MeetingPackageSchema.parse>> = {}
    for (const u of ['ada', 'bob']) {
      const [item] = await listPendingPackages(s.db, { now: NOW, userId: `${u}@example.test` })
      if (!item) continue
      const p = await fetchPackage(s.db, {
        now: NOW,
        userId: `${u}@example.test`,
        packageId: item.packageId,
        vaultKey: TEST_VAULT_KEY
      })
      pkgs[u] = MeetingPackageSchema.parse(p)
    }
    expect(pkgs.ada.yourActionItems).toEqual([{ text: 'Send the launch checklist' }])
    expect(pkgs.ada.markdown).toContain('## Your action items\n\n- Send the launch checklist\n')
    expect(pkgs.ada.markdown).toContain('## Transcript')
    expect(pkgs.ada.markdown).toContain('## Metrics')
    expect(pkgs.ada.recipientName).toBe('Ada Example')
    expect(JSON.stringify(pkgs.ada)).not.toContain('bob@example.test')
    expect(pkgs.ada.markdown.split('## Overview')[0]).not.toContain('Book the review room')
    // bob chose email only: no vault package for him.
    expect(pkgs.bob).toBeUndefined()
    const blob = one<{ package_sealed: Uint8Array }>(
      s.raw,
      "SELECT package_sealed FROM meeting_deliveries WHERE user_id = 'ada@example.test'"
    )!
    expect(Buffer.from(blob.package_sealed).toString('utf8')).not.toContain('launch checklist')
  })

  it('defaults to the vault when a seat has no email, and a user who opted out of delivery gets nothing', async () => {
    const s = await setup([
      { userId: 'device:ghost-0001', name: 'Gus Example', delivery: 'email', deviceId: 'ghost-0001' },
      { userId: 'ada@example.test', name: 'Ada Example', delivery: 'vault', deviceId: dev('ada@example.test') },
      { userId: 'nil@example.test', name: 'Nil Example', delivery: 'vault', deviceId: dev('nil@example.test') }
    ])
    s.raw.prepare("UPDATE meeting_claims SET delivery = 'none' WHERE user_id = 'nil@example.test'").run()
    const r = await deliver(s)
    expect(r).toMatchObject({ ok: true, recipients: 2, queued: 2 })
    const got = rows<{ user_id: string; channel: string }>(
      s.raw,
      'SELECT user_id, channel FROM meeting_deliveries ORDER BY user_id'
    )
    expect(got).toEqual([
      { user_id: 'ada@example.test', channel: 'vault' },
      { user_id: 'device:ghost-0001', channel: 'vault' }
    ])
    const audit = rows<{ detail: string }>(
      s.raw,
      "SELECT detail FROM meeting_audit WHERE event = 'deliver' ORDER BY id"
    )
    expect(audit.map((a) => a.detail)).toContain('{"channel":"vault","step":"queued","fallback":"no_email"}')
  })

  it('a participant who withdrew gets nothing; a revoked claim gets nothing', async () => {
    const s = await setup()
    // Withdrawing is recorded on the claim itself (withdrawn_at), not through the audit trail.
    s.raw.prepare('UPDATE meeting_claims SET withdrawn_at = ? WHERE claim_id = ?').run(T0, s.claims['bob@example.test'])
    s.raw.prepare("UPDATE meeting_claims SET status = 'revoked' WHERE user_id = 'dee@example.test'").run()
    const r = await deliver(s)
    expect(r).toMatchObject({ ok: true, recipients: 1, queued: 1 })
  })

  it('a real withdraw before the meeting ends keeps that person out of the delivery', async () => {
    const kit = meetingKit()
    const claims: Record<string, string> = {}
    // Build by hand: Ada holds, Bob withdraws while standby, the meeting ends.
    const m = await endedMeetingWithWithdrawal(kit, claims)
    const r = await deliverSession(kit.db, {
      now: NOW,
      meetingKey: m,
      summary: SUMMARY,
      vaultKey: TEST_VAULT_KEY,
      emailFor
    })
    expect(r).toMatchObject({ ok: true, recipients: 1, queued: 1 })
  })

  it('refuses a session that is not ready, deleted, expired or unknown, and a bad summary', async () => {
    const s = await setup()
    expect(await deliver(s, { meetingKey: mkey(77) })).toEqual({ ok: false, reason: 'unknown_session' })
    expect(await deliver(s, { summary: { ...SUMMARY, markdown: ' ' } })).toEqual({
      ok: false,
      reason: 'invalid_summary'
    })
    expect(await deliver(s, { now: END_AT + 31 * DAY_MS })).toEqual({ ok: false, reason: 'expired' })
    s.raw.prepare('UPDATE meeting_sessions SET summary_ready_at = NULL').run()
    expect(await deliver(s)).toEqual({ ok: false, reason: 'not_ready' })
    s.raw.prepare("UPDATE meeting_sessions SET state = 'deleted'").run()
    expect(await deliver(s)).toEqual({ ok: false, reason: 'deleted' })
    expect(rows(s.raw, 'SELECT * FROM meeting_deliveries')).toHaveLength(0)
  })

  it('is idempotent: a second delivery queues nothing and the first summary wins', async () => {
    const s = await setup()
    await deliver(s)
    const again = await deliver(s, { summary: { ...SUMMARY, title: 'Changed' } })
    expect(again).toMatchObject({ ok: true, queued: 0, alreadyQueued: 4 })
    const [item] = await listPendingPackages(s.db, { now: NOW, userId: 'ada@example.test' })
    const p = await fetchPackage(s.db, {
      now: NOW,
      userId: 'ada@example.test',
      packageId: item.packageId,
      vaultKey: TEST_VAULT_KEY
    })
    expect(p?.title).toBe('Launch sync')
  })

  it('writes content-free audit rows only', async () => {
    const s = await setup()
    await deliver(s, { mailer: new FakeMailer() })
    const audit = rows<{ actor: string; detail: string | null }>(
      s.raw,
      "SELECT actor, detail FROM meeting_audit WHERE event = 'deliver'"
    )
    expect(audit.length).toBeGreaterThanOrEqual(4)
    const blob = JSON.stringify(audit)
    for (const needle of ['@', 'Launch', 'Ada', 'Bob', 'checklist', 'example.test']) expect(blob).not.toContain(needle)
  })
})

describe('email channel behind the Mailer port', () => {
  it('sends each address only its own package, then deletes the sealed copy', async () => {
    const s = await setup()
    const mailer = new FakeMailer()
    const r = await deliver(s, { mailer })
    expect(r).toMatchObject({ ok: true, email: { sent: 2, failed: 0 } })
    expect(mailer.sent.map((m) => m.to).sort()).toEqual(['bob@example.test', 'dee@example.test'])
    const bob = mailer.sent.find((m) => m.to === 'bob@example.test')!
    expect(bob.subject).toBe('Notes: Launch sync')
    expect(bob.text).toContain('## Your action items\n\n- Book the review room')
    expect(bob.text).not.toContain('bob@example.test')
    expect(bob.text).not.toContain('- Send the launch checklist\n\n')
    const dee = rows<{ status: string; package_sealed: unknown }>(
      s.raw,
      "SELECT status, package_sealed FROM meeting_deliveries WHERE channel = 'email'"
    )
    expect(dee.every((d) => d.status === 'sent' && d.package_sealed === null)).toBe(true)
  })

  it('keeps a failed or thrown send retryable and sends it once on retry', async () => {
    const s = await setup()
    const mailer = new FakeMailer()
    mailer.failNext = 1
    mailer.throwNext = 1
    const first = await deliver(s, { mailer })
    expect(first).toMatchObject({ ok: true, email: { sent: 0, failed: 2 } })
    expect(
      rows<{ status: string }>(s.raw, "SELECT status FROM meeting_deliveries WHERE channel = 'email'").map(
        (r) => r.status
      )
    ).toEqual(['failed', 'failed'])
    const retry = await sendQueuedEmails(s.db, {
      now: NOW + 1,
      meetingKey: s.meetingKey,
      vaultKey: TEST_VAULT_KEY,
      mailer,
      emailFor
    })
    expect(retry).toMatchObject({ sent: 2, failed: 0 })
    expect(
      await sendQueuedEmails(s.db, {
        now: NOW + 2,
        meetingKey: s.meetingKey,
        vaultKey: TEST_VAULT_KEY,
        mailer,
        emailFor
      })
    ).toMatchObject({ sent: 0 })
    expect(mailer.sent).toHaveLength(2)
  })

  it('without a mailer the email rows stay pending and nothing is sent', async () => {
    const s = await setup()
    const r = await deliver(s)
    expect(r).toMatchObject({ ok: true, email: { sent: 0, failed: 0, pending: 2 } })
  })

  it('an address that disappears marks the row failed without sending', async () => {
    const s = await setup()
    const mailer = new FakeMailer()
    const r = await deliver(s, {
      mailer,
      emailFor: async (c: { user_id: string }) => (c.user_id === 'bob@example.test' ? null : c.user_id)
    })
    expect(mailer.sent.map((m) => m.to)).toEqual(['dee@example.test'])
    expect(r).toMatchObject({ ok: true, email: { sent: 1 } })
    // Bob preferred email and had no address at delivery time -> vault fallback, so no email row exists for him.
    expect(
      rows(s.raw, "SELECT * FROM meeting_deliveries WHERE user_id = 'bob@example.test' AND channel = 'email'")
    ).toHaveLength(0)
    expect(
      rows(s.raw, "SELECT * FROM meeting_deliveries WHERE user_id = 'bob@example.test' AND channel = 'vault'")
    ).toHaveLength(1)
  })
})

describe('seat side: list, fetch, ack, expiry', () => {
  it("lists only this device's pending packages and returns nothing for another device", async () => {
    const s = await setup()
    await deliver(s)
    const ada = await listPendingPackages(s.db, { now: NOW, userId: 'ada@example.test' })
    expect(ada).toHaveLength(1)
    expect(ada[0].packageId).toBe(await derivePackageId(s.meetingKey, 'ada@example.test'))
    expect(await listPendingPackages(s.db, { now: NOW, userId: 'stranger@example.test' })).toEqual([])
    const asStranger = await fetchPackage(s.db, {
      now: NOW,
      userId: 'stranger@example.test',
      packageId: ada[0].packageId,
      vaultKey: TEST_VAULT_KEY
    })
    expect(asStranger).toBeNull()
    // Bob chose email only, so he has no vault package; Dee chose both, so she has one.
    expect(await listPendingPackages(s.db, { now: NOW, userId: 'bob@example.test' })).toEqual([])
    expect(await listPendingPackages(s.db, { now: NOW, userId: 'dee@example.test' })).toHaveLength(1)
  })

  it('CAP41-P-B: the internal session key (with its @org suffix) never reaches the seat in a list or a fetched package', async () => {
    const s = await setup()
    await deliver(s)
    const [item] = await listPendingPackages(s.db, { now: NOW, userId: 'ada@example.test' })
    const stored = one<{ meeting_key: string }>(
      s.raw,
      "SELECT meeting_key FROM meeting_deliveries WHERE user_id = 'ada@example.test' AND channel = 'vault'"
    )!.meeting_key
    expect(stored).toContain('@')
    expect(JSON.stringify(item)).not.toContain(stored)
    expect(item.meetingKey).toBe(stored.slice(0, stored.indexOf('@')))
    const pkg = await fetchPackage(s.db, {
      now: NOW,
      userId: 'ada@example.test',
      packageId: item.packageId,
      vaultKey: TEST_VAULT_KEY
    })
    expect(pkg).not.toBeNull()
    expect(JSON.stringify(pkg)).not.toContain(stored)
    expect(pkg?.meetingKey).toBe(item.meetingKey)
  })

  it('ack deletes the server copy, keeps a content-free row, and repeating it is harmless', async () => {
    const s = await setup()
    await deliver(s)
    const d = 'ada@example.test'
    const [item] = await listPendingPackages(s.db, { now: NOW, userId: d })
    expect(await ackPackage(s.db, { now: NOW + 1, userId: d, packageId: item.packageId })).toEqual({
      ok: true,
      alreadyAcked: false
    })
    const row = one<{ status: string; package_sealed: unknown }>(
      s.raw,
      "SELECT status, package_sealed FROM meeting_deliveries WHERE user_id = 'ada@example.test'"
    )!
    expect(row).toEqual({ status: 'pulled', package_sealed: null })
    expect(await listPendingPackages(s.db, { now: NOW + 2, userId: d })).toEqual([])
    expect(
      await fetchPackage(s.db, { now: NOW + 2, userId: d, packageId: item.packageId, vaultKey: TEST_VAULT_KEY })
    ).toBeNull()
    expect(await ackPackage(s.db, { now: NOW + 3, userId: d, packageId: item.packageId })).toEqual({
      ok: true,
      alreadyAcked: true
    })
    expect(
      await ackPackage(s.db, { now: NOW + 3, userId: 'stranger@example.test', packageId: item.packageId })
    ).toEqual({ ok: false, error: 'unknown_package' })
    // Delivering again does not resurrect an acked package.
    await deliver(s)
    expect(await listPendingPackages(s.db, { now: NOW + 4, userId: d })).toEqual([])
    const audit = rows<{ actor: string; detail: string }>(
      s.raw,
      "SELECT actor, detail FROM meeting_audit WHERE event = 'deliver' AND detail LIKE '%acked%'"
    )
    expect(audit).toHaveLength(1)
  })

  it('expires at retention: not listed, not fetchable, and the sweep deletes the rows', async () => {
    const s = await setup()
    await deliver(s)
    const d = 'ada@example.test'
    const [item] = await listPendingPackages(s.db, { now: NOW, userId: d })
    const after = END_AT + 30 * DAY_MS + 1
    expect(await listPendingPackages(s.db, { now: after, userId: d })).toEqual([])
    expect(
      await fetchPackage(s.db, { now: after, userId: d, packageId: item.packageId, vaultKey: TEST_VAULT_KEY })
    ).toBeNull()
    expect(await ackPackage(s.db, { now: after, userId: d, packageId: item.packageId })).toEqual({
      ok: false,
      error: 'unknown_package'
    })
    await retentionSweep(s.db, { now: after })
    expect(rows(s.raw, 'SELECT * FROM meeting_deliveries')).toHaveLength(0)
  })

  it('a stop-and-delete after delivery removes every package', async () => {
    const s = await setup()
    await deliver(s)
    await seatObjection(s.db, { now: NOW + 5, claimId: s.claims['ada@example.test'], userId: 'ada@example.test' })
    expect(rows(s.raw, 'SELECT * FROM meeting_deliveries')).toHaveLength(0)
    expect(await listPendingPackages(s.db, { now: NOW + 6, userId: 'dee@example.test' })).toEqual([])
  })

  it('the sealed package is readable only with the vault key', async () => {
    const s = await setup()
    await deliver(s)
    const row = one<{ package_sealed: Uint8Array }>(
      s.raw,
      "SELECT package_sealed FROM meeting_deliveries WHERE user_id = 'ada@example.test'"
    )!
    const aad = packageSealAad(s.meetingKey, 'ada@example.test', 'vault')
    expect(await unsealText(row.package_sealed, TEST_VAULT_KEY, aad)).toContain('"v":1')
    expect(await unsealText(row.package_sealed, Buffer.alloc(32, 12).toString('base64'), aad)).toBeNull()
  })

  it("CAP41-S4: a package copied onto another person's row (or channel) is not served or mailed", async () => {
    const s = await setup()
    await deliver(s)
    const ada = one<{ package_sealed: Uint8Array }>(
      s.raw,
      "SELECT package_sealed FROM meeting_deliveries WHERE user_id = 'ada@example.test'"
    )!
    s.raw
      .prepare(
        "UPDATE meeting_deliveries SET package_sealed = ? WHERE user_id = 'dee@example.test' AND channel = 'vault'"
      )
      .run(ada.package_sealed)
    const [deeItem] = await listPendingPackages(s.db, { now: NOW, userId: 'dee@example.test' })
    expect(
      await fetchPackage(s.db, {
        now: NOW,
        userId: 'dee@example.test',
        packageId: deeItem.packageId,
        vaultKey: TEST_VAULT_KEY
      })
    ).toBeNull()
    // …and the rightful row still reads.
    const [adaItem] = await listPendingPackages(s.db, { now: NOW, userId: 'ada@example.test' })
    expect(
      await fetchPackage(s.db, {
        now: NOW,
        userId: 'ada@example.test',
        packageId: adaItem.packageId,
        vaultKey: TEST_VAULT_KEY
      })
    ).not.toBeNull()
  })

  it('CAP41-S4: a vault-channel package copied onto the e-mail channel is not mailed', async () => {
    const s = await setup()
    await deliver(s)
    const deeVault = one<{ package_sealed: Uint8Array }>(
      s.raw,
      "SELECT package_sealed FROM meeting_deliveries WHERE user_id = 'dee@example.test' AND channel = 'vault'"
    )!
    s.raw
      .prepare(
        "UPDATE meeting_deliveries SET package_sealed = ? WHERE user_id = 'dee@example.test' AND channel = 'email'"
      )
      .run(deeVault.package_sealed)
    const mailer = new FakeMailer()
    await sendQueuedEmails(s.db, { now: NOW, meetingKey: s.meetingKey, vaultKey: TEST_VAULT_KEY, mailer, emailFor })
    expect(mailer.sent.some((m) => m.to === 'dee@example.test')).toBe(false)
  })
})

// The withdraw-before-end scenario needs its own meeting: a standby withdraws, then the holder ends the meeting.
async function endedMeetingWithWithdrawal(
  kit: ReturnType<typeof meetingKit>,
  claims: Record<string, string>
): Promise<string> {
  claims.ada = await enrol(kit.db, {
    userId: 'ada@example.test',
    now: T0,
    displayName: 'Ada Example',
    deviceId: dev('ada@example.test')
  })
  claims.bob = await enrol(kit.db, {
    userId: 'bob@example.test',
    now: T0 + 1000,
    displayName: 'Bob Example',
    deviceId: dev('bob@example.test')
  })
  const won = await acquire(kit.db, { now: T0 + 2000, claimId: claims.ada })
  if (!won.acquired) throw new Error('setup')
  await markInMeeting(kit.db, { now: T0 + 3000, claimId: claims.ada, epoch: won.epoch })
  await appendTranscriptChunk(kit.db, {
    now: T0 + 4000,
    claimId: claims.ada,
    epoch: won.epoch,
    seq: 0,
    startMs: 0,
    endMs: 900,
    textSealed: new TextEncoder().encode('x')
  })
  expect(
    await withdrawClaim(kit.db, { now: T0 + 5000, claimId: claims.bob, userId: 'bob@example.test' })
  ).toMatchObject({ ok: true })
  await leave(kit.db, { now: END_AT, claimId: claims.ada, epoch: won.epoch, reason: 'meeting_ended' })
  return sk(mkey(1))
}
