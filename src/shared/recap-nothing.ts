/** What a summary writes to say a list is empty: "N/A", "None.", "Aucune action mentionnée.", "s/o", "-". */
const NOTHING =
  /^(?:n\/a|n\.a|none|nil|rien(?: a signaler)?|ras|s\/o|sans objet|not applicable|aucun(?:e|s|es)?|neant|no (?:action items?|next steps?)|aucune? (?:action|tache|prochaine etape))(?: (?:were |was )?(?:stated|identified|mentioned|noted|recorded|mentionnee?|indiquee?))?(?: (?:in (?:the|this) (?:transcript|meeting|call)|dans (?:la transcription|la reunion|cette reunion)))?$/

/** True only when the whole line says nothing: a task that merely contains such a word is still a task. */
export function saysNothing(line: string): boolean {
  const bare = line
    .replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '')
    .replace(/^\[[ xX]\]\s*/, '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/^[\s*_("']+|[\s*_)"'.!]+$/g, '')
  return !/[\p{L}\p{N}]/u.test(bare) || NOTHING.test(bare)
}
