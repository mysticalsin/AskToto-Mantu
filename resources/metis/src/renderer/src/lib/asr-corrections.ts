import { AsrCorrectionPairSchema, type PublicSettings } from '@shared/ipc'

type AsrCorrection = PublicSettings['asrCorrections'][number]

/** One `heard => correct` line per correction, in order. */
export function serializeAsrCorrections(items: AsrCorrection[]): string {
  return items.map((item) => `${item.from} => ${item.to}`).join('\n')
}

/**
 * Complete rows the editor can save, plus the 1-based lines it refuses; the cap is the settings schema limit.
 * A pair over the schema's 80-character side limit is refused here, not by main: main drops the whole key when
 * one pair fails, so the saved list must already pass.
 */
export function splitAsrCorrections(raw: string): { kept: AsrCorrection[]; overLong: number[] } {
  const kept: AsrCorrection[] = []
  const overLong: number[] = []
  const lines = raw.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const separator = lines[i].indexOf('=>')
    if (separator < 0) continue
    const from = lines[i].slice(0, separator).trim()
    const to = lines[i].slice(separator + 2).trim()
    if (!from) continue
    const pair = { from, to }
    if (!AsrCorrectionPairSchema.safeParse(pair).success) {
      overLong.push(i + 1)
      continue
    }
    kept.push(pair)
  }
  return { kept: kept.slice(0, 100), overLong }
}

/** Parses only complete correction rows and caps the list at the settings schema limit. */
export function parseAsrCorrections(raw: string): AsrCorrection[] {
  return splitAsrCorrections(raw).kept
}

/** Nothing to add. An empty brain list is not "no new names" — there were no names. */
export function vocabSuggestionEmptyCopy(nameCount: number): string {
  if (nameCount === 0) return 'No meeting names to suggest.'
  return 'No new names to suggest from your meetings.'
}

/** Brain names not yet covered by a correction (same `from`, folded) or present byte-identical as a `to`. */
export function suggestedAsrNames(names: string[], corrections: AsrCorrection[]): string[] {
  const covered = new Set(corrections.flatMap((c) => [c.from.trim().toLowerCase(), c.to.trim()]))
  return names.filter(
    (n) =>
      !covered.has(n.toLowerCase()) &&
      !covered.has(n) &&
      AsrCorrectionPairSchema.safeParse({ from: n.toLowerCase(), to: n }).success
  )
}

/** Order-sensitive equality for the correction editor. */
export function sameAsrCorrections(a: AsrCorrection[], b: AsrCorrection[]): boolean {
  return (
    a.length === b.length &&
    a.every((correction, index) => correction.from === b[index].from && correction.to === b[index].to)
  )
}
