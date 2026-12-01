/** Word-level error rate for fixture scoring. Punctuation is ignored and case does not count. */
export function wordErrorRate(reference: string, hypothesis: string): number {
  const ref = reference.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').split(/\s+/).filter(Boolean)
  const hyp = hypothesis.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').split(/\s+/).filter(Boolean)
  if (ref.length === 0) return hyp.length === 0 ? 0 : 1
  const rows = ref.length + 1
  const cols = hyp.length + 1
  const d: number[][] = Array.from({ length: rows }, () => Array(cols).fill(0))
  for (let i = 0; i < rows; i++) d[i]![0] = i
  for (let j = 0; j < cols; j++) d[0]![j] = j
  for (let i = 1; i < rows; i++) {
    for (let j = 1; j < cols; j++) {
      const cost = ref[i - 1] === hyp[j - 1] ? 0 : 1
      d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost)
    }
  }
  return d[ref.length]![hyp.length]! / ref.length
}
