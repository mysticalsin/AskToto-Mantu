/**
 * Which readers may see which stored extractions (plan D4, D9). Recruiting calls live in their own context: they never
 * appear in sales, deal, account, coaching or briefing readers, in the published wiki, or in the Review entity strip.
 * Every reader of stored extractions goes through this one predicate so the rule cannot drift per reader.
 */
export interface HasCallType {
  call_type?: { category: string } | undefined
}

export const isRecruitingExtraction = (x: HasCallType | null | undefined): boolean =>
  x?.call_type?.category === 'recruiting'

/** True when a sales, deal, account, coaching or briefing reader may use the extraction. */
export const isSalesReadable = (x: HasCallType | null | undefined): boolean => !isRecruitingExtraction(x)
