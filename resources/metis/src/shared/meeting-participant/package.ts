/**
 * CAP-41 delivery package: the ONE document the Operator builds per enrolled recipient and the desktop files into the
 * recipient's second-brain inbox. Shared by both sides so the wire shape cannot drift. It carries only what was said in
 * the meeting (overview, key points, action items, transcript, metrics) plus that person's own action items by name;
 * it never carries anyone's private Métis context or any other recipient's address.
 */
import { z } from 'zod'

export const MEETING_PACKAGE_ID = /^[0-9a-f]{32}$/
export const MAX_PACKAGE_MARKDOWN_CHARS = 1_000_000

export const PackageIdSchema = z.string().regex(MEETING_PACKAGE_ID)

export const MeetingPackageSchema = z.strictObject({
  v: z.literal(1),
  packageId: PackageIdSchema,
  meetingKey: z.string().regex(/^m1:[A-Za-z0-9_-]{43}$/),
  title: z.string().min(1).max(200),
  endedAt: z.number().int().nonnegative().nullable(),
  recipientName: z.string().min(1).max(120),
  /** The note body: three-part summary, this person's action items, transcript and metrics. */
  markdown: z.string().min(1).max(MAX_PACKAGE_MARKDOWN_CHARS),
  notes: z.strictObject({
    overview: z.string().max(20_000),
    keyPoints: z
      .array(
        z.strictObject({
          topic: z.string().max(500),
          speaker: z.string().max(200).nullable(),
          text: z.string().max(5_000)
        })
      )
      .max(500),
    actionItems: z
      .array(z.strictObject({ text: z.string().max(2_000), owner: z.string().max(200).nullable() }))
      .max(500)
  }),
  /** Action items assigned to this recipient by name. */
  yourActionItems: z.array(z.strictObject({ text: z.string().max(2_000) })).max(500)
})
export type MeetingPackage = z.infer<typeof MeetingPackageSchema>

export const PackageListResponseSchema = z.strictObject({
  ok: z.literal(true),
  packages: z
    .array(
      z.strictObject({ packageId: PackageIdSchema, meetingKey: z.string(), createdAt: z.number().int().nonnegative() })
    )
    .max(100)
})
export type PackageListResponse = z.infer<typeof PackageListResponseSchema>

export const PackageFetchResponseSchema = z.strictObject({ ok: z.literal(true), package: MeetingPackageSchema })
export const PackageAckResponseSchema = z.strictObject({ ok: z.literal(true), alreadyAcked: z.boolean() })
