/**
 * Checked Section-Diff Validation & Deterministic App-Owned Change Log for Brain narratives.
 *
 * Clean-room invariant enforcement:
 *  - Section updates declare `{ keep: true }` or `{ text, reason, removedRefs? }`.
 *  - Silently dropping an existing `[meeting, date]` or `[source]` citation is rejected unless
 *    the citation is explicitly declared in `removedRefs` with an audit reason.
 *  - Unresolved placeholders (`[TBD]`, `[TODO]`, `TODO:`, `FIXME`, `{{...}}`, `[insert ...]`)
 *    are blocked before reaching published Brain notes.
 *  - ID-keyed list operations (`add`, `edit`, `retract`, `merge`) preserve citations across merges
 *    and never allow silent deletions.
 *  - Change Log entries are appended deterministically by app code so prior history cannot be
 *    rewritten or hallucinated.
 */

const PLACEHOLDER_PATTERNS: readonly RegExp[] = [
  /\[(?:tbd|todo|placeholder|pending|unknown\s+source)\]/gi,
  /\[\s*insert\b[^\]]*\]/gi,
  /\b(?:TODO|FIXME)\s*:/g,
  /\{\{[^}]{1,80}\}\}/g
]

// Matches receipt citations like `[Kickoff Call, 2026-10-01]` or `[call-notes.md]` while ignoring
// placeholder tokens (`[TBD]`) and numeric/single-char tags.
const CITATION_RE = /\[([^\[\]\n]{3,160})\]/g
const PLACEHOLDER_TOKEN_RE = /^(?:tbd|todo|placeholder|pending|insert\b.*)$/i

export type SectionPatch =
  | { keep: true }
  | {
      keep?: false
      text: string
      reason: string
      removedRefs?: readonly string[]
    }

export interface SectionPatchViolation {
  code: 'missing-reason' | 'dropped-citation' | 'placeholder-leak' | 'missing-id' | 'duplicate-id'
  detail: string
}

export type SectionPatchResult =
  | { ok: true; changed: boolean; text: string; reason: string | null }
  | { ok: false; violations: SectionPatchViolation[] }

/** Normalizes a citation label for case- and whitespace-insensitive comparison. */
function normRef(ref: string): string {
  return ref.replace(/\s+/g, ' ').trim().toLowerCase()
}

/**
 * Extracts receipt citations (`[meeting, date]` or `[source.md]`) from Brain narrative text.
 * Markdown hyperlinks `[label](url)` are skipped unless their label itself looks like a receipt
 * containing a date or `.md` source file.
 */
export function extractBracketCitations(text: string): string[] {
  const found: string[] = []
  const seen = new Set<string>()
  CITATION_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = CITATION_RE.exec(text)) !== null) {
    const inner = m[1]!.replace(/\s+/g, ' ').trim()
    if (!inner || PLACEHOLDER_TOKEN_RE.test(inner)) continue
    const afterIdx = m.index + m[0].length
    const isMarkdownLink = text[afterIdx] === '('
    const looksLikeReceipt =
      /\b20\d{2}-\d{2}-\d{2}\b/.test(inner) || /\.md\b/i.test(inner) || inner.includes(',')
    if (isMarkdownLink && !looksLikeReceipt) continue
    if (!isMarkdownLink && !looksLikeReceipt) continue
    const key = normRef(inner)
    if (!seen.has(key)) {
      seen.add(key)
      found.push(inner)
    }
  }
  return found
}

/** Detects unresolved placeholder strings that must never be published into Brain notes. */
export function detectPlaceholderLeaks(text: string): string[] {
  const leaks: string[] = []
  for (const re of PLACEHOLDER_PATTERNS) {
    re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(text)) !== null) {
      leaks.push(m[0])
    }
  }
  return leaks
}

/** Validates a section-level diff patch against citation-preservation and placeholder invariants. */
export function validateSectionPatch(currentText: string, patch: SectionPatch): SectionPatchResult {
  if (patch.keep === true) {
    return { ok: true, changed: false, text: currentText, reason: null }
  }
  const violations: SectionPatchViolation[] = []
  const reason = patch.reason.replace(/\s+/g, ' ').trim()
  if (!reason) {
    violations.push({ code: 'missing-reason', detail: 'Non-keep section patch requires a non-empty reason.' })
  }

  const leaks = detectPlaceholderLeaks(patch.text)
  for (const leak of leaks) {
    violations.push({ code: 'placeholder-leak', detail: `Blocked unresolved placeholder: ${leak}` })
  }

  const prevRefs = extractBracketCitations(currentText)
  const nextRefs = new Set(extractBracketCitations(patch.text).map(normRef))
  const declaredRemoved = new Set((patch.removedRefs ?? []).map(normRef))

  for (const ref of prevRefs) {
    const key = normRef(ref)
    if (!nextRefs.has(key) && !declaredRemoved.has(key)) {
      violations.push({
        code: 'dropped-citation',
        detail: `Citation [${ref}] was removed without listing it in removedRefs.`
      })
    }
  }

  if (violations.length > 0) return { ok: false, violations }
  return { ok: true, changed: patch.text !== currentText, text: patch.text, reason }
}

export interface IdKeyedItem {
  id: string
  text: string
}

export type IdKeyedListOp<T extends IdKeyedItem> =
  | { op: 'add'; item: T; reason: string }
  | { op: 'edit'; id: string; text: string; reason: string; removedRefs?: readonly string[] }
  | { op: 'retract'; id: string; reason: string }
  | { op: 'merge'; fromIds: readonly string[]; intoId: string; text: string; reason: string; removedRefs?: readonly string[] }

export type IdKeyedListResult<T extends IdKeyedItem> =
  | { ok: true; items: T[]; changeReasons: string[] }
  | { ok: false; violations: SectionPatchViolation[] }

/**
 * Applies deterministic ID-keyed list operations (`add`, `edit`, `retract`, `merge`) while
 * enforcing citation preservation and placeholder blocking across every mutation.
 */
export function applyIdKeyedListOps<T extends IdKeyedItem>(
  current: readonly T[],
  ops: readonly IdKeyedListOp<T>[]
): IdKeyedListResult<T> {
  const items: T[] = current.map((x) => ({ ...x }))
  const violations: SectionPatchViolation[] = []
  const changeReasons: string[] = []

  for (const op of ops) {
    const reason = op.reason.replace(/\s+/g, ' ').trim()
    if (!reason) {
      violations.push({ code: 'missing-reason', detail: `List op '${op.op}' requires a non-empty reason.` })
      continue
    }

    if (op.op === 'add') {
      if (items.some((x) => x.id === op.item.id)) {
        violations.push({ code: 'duplicate-id', detail: `Item id '${op.item.id}' already exists.` })
        continue
      }
      const leaks = detectPlaceholderLeaks(op.item.text)
      if (leaks.length > 0) {
        violations.push({ code: 'placeholder-leak', detail: `Blocked placeholder in '${op.item.id}': ${leaks[0]}` })
        continue
      }
      items.push({ ...op.item })
      changeReasons.push(`Added ${op.item.id}: ${reason}`)
    } else if (op.op === 'edit') {
      const idx = items.findIndex((x) => x.id === op.id)
      if (idx < 0) {
        violations.push({ code: 'missing-id', detail: `Cannot edit unknown id '${op.id}'.` })
        continue
      }
      const checked = validateSectionPatch(items[idx]!.text, {
        text: op.text,
        reason,
        removedRefs: op.removedRefs
      })
      if (!checked.ok) {
        violations.push(...checked.violations)
        continue
      }
      items[idx] = { ...items[idx]!, text: checked.text }
      changeReasons.push(`Edited ${op.id}: ${reason}`)
    } else if (op.op === 'retract') {
      const idx = items.findIndex((x) => x.id === op.id)
      if (idx < 0) {
        violations.push({ code: 'missing-id', detail: `Cannot retract unknown id '${op.id}'.` })
        continue
      }
      items.splice(idx, 1)
      changeReasons.push(`Retracted ${op.id}: ${reason}`)
    } else if (op.op === 'merge') {
      const targetIdx = items.findIndex((x) => x.id === op.intoId)
      if (targetIdx < 0) {
        violations.push({ code: 'missing-id', detail: `Cannot merge into unknown id '${op.intoId}'.` })
        continue
      }
      const sourceItems: T[] = [items[targetIdx]!]
      let missingSource = false
      for (const fid of op.fromIds) {
        if (fid === op.intoId) continue
        const found = items.find((x) => x.id === fid)
        if (!found) {
          violations.push({ code: 'missing-id', detail: `Cannot merge unknown source id '${fid}'.` })
          missingSource = true
        } else {
          sourceItems.push(found)
        }
      }
      if (missingSource) continue

      const combinedPrior = sourceItems.map((s) => s.text).join('\n')
      const checked = validateSectionPatch(combinedPrior, {
        text: op.text,
        reason,
        removedRefs: op.removedRefs
      })
      if (!checked.ok) {
        violations.push(...checked.violations)
        continue
      }
      const removeSet = new Set(op.fromIds.filter((fid) => fid !== op.intoId))
      const updated = items
        .filter((x) => !removeSet.has(x.id))
        .map((x) => (x.id === op.intoId ? { ...x, text: checked.text } : x))
      items.length = 0
      items.push(...updated)
      changeReasons.push(`Merged ${op.fromIds.join(', ')} into ${op.intoId}: ${reason}`)
    }
  }

  if (violations.length > 0) return { ok: false, violations }
  return { ok: true, items, changeReasons }
}

export interface DeterministicChangeLogEntry {
  date: string
  text: string
}

/**
 * Deterministic app-owned Change Log merger:
 *  - Drops entries containing unresolved placeholders.
 *  - Deduplicates identical `(date, text)` rows.
 *  - Preserves existing history while sorting newest-first with deterministic lexical tie-break.
 *  - Caps to `maxEntries`.
 */
export function normalizeDeterministicChangeLog(
  rows: readonly DeterministicChangeLogEntry[],
  maxEntries = 10
): DeterministicChangeLogEntry[] {
  const seen = new Set<string>()
  const clean: DeterministicChangeLogEntry[] = []
  for (const row of rows) {
    const date = row.date.replace(/[\r\n\x00-\x1f]+/g, ' ').trim()
    const text = row.text.replace(/[\r\n\x00-\x1f]+/g, ' ').trim()
    if (!text || detectPlaceholderLeaks(text).length > 0) continue
    const key = `${date}\0${text}`
    if (seen.has(key)) continue
    seen.add(key)
    clean.push({ date, text })
  }
  return clean
    .sort((a, b) => (a.date === b.date ? a.text.localeCompare(b.text) : a.date > b.date ? -1 : 1))
    .slice(0, Math.max(1, maxEntries))
}

/** Appends new app-owned dated lines to an existing Change Log without rewriting prior history. */
export function appendDeterministicChangeLog(
  existing: readonly DeterministicChangeLogEntry[],
  additions: readonly DeterministicChangeLogEntry[],
  maxEntries = 20
): DeterministicChangeLogEntry[] {
  return normalizeDeterministicChangeLog([...existing, ...additions], maxEntries)
}
