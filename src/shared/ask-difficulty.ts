/**
 * ask-difficulty.ts: does a question show it needs more than the cheapest model?
 *
 * Every question starts cheap. It goes one step up at 2 points: one strong piece of evidence, or two different weak
 * ones. A single everyday technical word ("migrate", "forecast") is never enough. Pure, English and French alike;
 * patterns are written without accents because the text is folded first. Reasons are labels, never the user's words.
 */
export const DIFFICULTY_REASONS = [
  'depth',
  'proof',
  'bug',
  'design',
  'concurrency',
  'choice',
  'analysis',
  'judgement',
  'cause',
  'subject',
  'code_block',
  'long',
  'constraints',
  'plain_task',
  'careful_claim'
] as const
export type DifficultyReason = (typeof DIFFICULTY_REASONS)[number]

export interface Difficulty {
  tier: 'base' | 'think'
  score: number
  reasons: DifficultyReason[]
}

const THRESHOLD = 2

const DEPTH =
  /\b(think (?:hard|harder|deeply|carefully|step[- ]by[- ]step|it through)|reason through|in[- ]depth|deep dive|thorough(?:ly)?|rigorous(?:ly)?|detailed (?:analysis|plan|report)|take your time|reflechi\w* (?:bien|a fond|en profondeur|etape par etape|soigneusement|avant)|en profondeur|approfondie?s?|rigoureu\w+|prends? (?:bien )?le temps|(?:analyse|plan|rapport) detaillee?)\b/
const PROOF =
  /\b(prove (?:that|this|the|by)|theorem|theoreme|proof (?:by|that|of the)|by induction|par recurrence|derivation|derive (?:the|a|an)|demontr(?:e|er|ez)|prouv(?:e|er|ez) (?:que|ce))\b/
const DESIGN =
  /\b(?:design|architect|model|concois|concevoir|concevez|modelise[rz]?)\b[^.?!\n]{0,60}\b(?:system|schema|database|service|architecture|api|pipeline|platform|data model|systeme|base de donnees|plateforme)\b|\b(?:schema|system) design\b/
// "concurrent" alone is French for "competitor", so it needs a technical companion.
const CONCURRENCY =
  /\b(concurrency|concurrent (?:access|requests?|writes?|users)|acces concurrents?|race condition|condition de course|free of races|deadlock|interblocage|thread[- ]?safe|multi[- ]?thread\w*|mutex|async\/await|lock[- ]?free|distributed (?:[\w-]+ ){0,3}(?:system|cache|lock|limiter|queue|transaction))\b/
const ERROR_TEXT =
  /\b(?:[a-z]{2,40}(?:error|exception)|stack ?trace|traceback|segfault|segmentation fault|trace d'erreur)\b/
const BROKEN =
  /\b(bugs?|bogues?|errors?|erreurs?|crash\w*|fails?|wrong|broken|why|plante\w*|echoue\w*|incorrecte?|pourquoi)\b/
const CHOICE =
  /\b(or|versus|vs|which|between|choose|should (?:we|i)|ou|lequel|laquelle|faut[- ]il|dois[- ]je|devons[- ]nous|choisir|entre|face a)\b/
const CRITERIA =
  /\b(cost|price|budget|time|deadline|delay|risk|margin|quality|speed|scalab\w+|security|maintain\w+|skills|effort|compliance|performance|salary|commute|cout|prix|delai|calendrier|risque|marge|qualite|rapidite|securite|competences|salaire|trajet|evolution|conformite)s?\b/g

const ONE_POINT: ReadonlyArray<readonly [DifficultyReason, RegExp]> = [
  [
    'analysis',
    /\b(analy[sz]\w*|analis\w*|evaluat\w*|evalue\w*|assess\w*|critiqu\w*|review|weigh|trade-?offs?|pros and cons|compar\w+|strateg\w+|forecast|diagnos\w*|optimi[sz]\w*|refactor\w*|investigat\w*|troubleshoot\w*|audit|examine\w*|avantages et (?:les )?inconvenients|compromis|arbitrage|previsions?)\b/
  ],
  [
    'judgement',
    /\b(recommend\w*|recommand\w*|conseill\w*|which (?:is|one is|would be) better|which (?:of|should)|what should|should (?:we|i)|best (?:approach|way|option)|faut[- ]il|que faut|dois[- ]je|devons[- ]nous|devrions[- ]nous|lequel|laquelle|(?:these|the) two|ces deux|push back|negoci\w+)\b/
  ],
  [
    'cause',
    /\b(?:root cause|cause (?:racine|profonde)|why\b[^.?!\n]{0,80}\b(?:went|drop\w*|increas\w*|decreas\w*|fail\w*|slow\w*|declin\w*|keep\w*|doubl\w*)|pourquoi\b[^.?!\n]{0,80}\b(?:baiss\w*|augment\w*|chut\w*|echou\w*|lent\w*|perd\w*|doubl\w*))\b/
  ],
  [
    'subject',
    /\b(architecture|micro-?services?|monolith\w*|database|base de donnees|schema|sql|query|requete|module|function|class|code|codebase|parser|algorithm\w*|backend|server|serveur|api|latency|latence|throughput|memory leak|fuite memoire|migrat\w+|migrer|kubernetes|postgres\w*|mysql|dependenc\w+|dependance|contract|contrat|clause|liabilit\w+|responsabilite|penalt\w+|penalites?|pricing|margin|marge|compliance|conformite|proposal|proposition|bid|rfp|appel d'offres|cahier des charges|revenue|churn|vendors?|prestataires?)\b/
  ]
]

const POLITE =
  /^(?:(?:please|pls|hi|hey|bonjour|stp|svp|merci de|can you|could you|would you|peux[- ]tu|pourrais[- ]tu|pouvez[- ]vous|pourriez[- ]vous)[ ,]+){0,3}/
// A plain transformation: the pasted material is the object of the task, so its words are not evidence.
const TRANSFORM =
  /^(?:translate|traduis\w*|rewrite|rephrase|reword|reformule\w*|reecri\w*|proofread|fix the (?:grammar|spelling|typos)|corrige[rz]? les fautes|summari[sz]e|sum up|tl;?dr|resume[rz]?|define|definis\w*|list|liste[rz]?|convert\w*|add (?:some )?comments|ajoute des commentaires|make (?:it|this) (?:shorter|longer|more \w+)|raccourci\w*|explain what this|explique ce que|give me the key points|(?:draft|write|redige[rz]?|ecris)\b[^.?!\n]{0,40}\b(?:e-?mail|mail|message|note|reply|reponse|mot))\b/
const LOOKUP =
  /^(?:(?:what|who)(?:'s| is| are| was) (?:a |an )?(?!the )|what does .{1,40} mean|c'?est quoi|c quoi|qu'est[- ]ce qu(?:e |')une? |qui est|que signifie)/
const SECOND_ASK =
  /\b(?:and|then|et|puis) (?:then )?(?:assess|analy[sz]e|recommend|evaluate|compare|identify|tell me (?:which|why|what)|explain why|evalue|analyse|recommande|dis[- ]moi|explique pourquoi)/

/** Only the ends of a huge paste are read: that is where the ask is, and it keeps the check under a millisecond. */
const HEAD = 4000
const TAIL = 2000
const clip = (t: string): string => (t.length > HEAD + TAIL ? `${t.slice(0, HEAD)}\n${t.slice(-TAIL)}` : t)
const fold = (t: string): string => clip(t).toLowerCase().replace(/’/g, "'").normalize('NFD').replace(/\p{M}/gu, '')

/** Splits on a fence marker; an unclosed last fence is ordinary text. */
function unfence(text: string, marker: string): { outside: string; inside: string } {
  const parts = text.split(marker)
  if (parts.length % 2 === 0) parts.push(parts.splice(-2, 2).join(marker))
  return {
    outside: parts.filter((_, i) => i % 2 === 0).join(' '),
    inside: parts.filter((_, i) => i % 2 === 1).join('\n')
  }
}

/** True when the first or last line only asks to transform or look something up. */
function isPlainTask(prose: string): boolean {
  const lines = prose.split('\n').filter((l) => l.trim())
  const last = lines[lines.length - 1] ?? ''
  const openings = [
    lines[0]?.split(':')[0] ?? '',
    last
      .slice(-200)
      .split(/[.!?] /)
      .filter(Boolean)
      .pop() ?? ''
  ]
  return openings.some((line) => {
    const ask = line.trim().slice(0, 200).replace(POLITE, '')
    if (DEPTH.test(ask) || SECOND_ASK.test(ask)) return false
    return TRANSFORM.test(ask) || (prose.length <= 80 && LOOKUP.test(ask))
  })
}

export function assessDifficulty(text: string): Difficulty {
  // Injected meeting or screen context sits between triple quotes and never counts.
  const own = unfence(unfence(text || '', '"""').outside, '```')
  const length = own.outside.trim().length
  const prose = fold(own.outside).trim()
  const code = fold(own.inside)
  if (isPlainTask(prose)) return { tier: 'base', score: 0, reasons: ['plain_task'] }

  const reasons: DifficultyReason[] = []
  let score = 0
  const add = (reason: DifficultyReason, points: number, found: boolean): void => {
    if (!found) return
    reasons.push(reason)
    score += points
  }
  add('depth', 2, DEPTH.test(prose))
  add('proof', 2, PROOF.test(prose))
  add('design', 2, DESIGN.test(prose))
  add('concurrency', 2, CONCURRENCY.test(prose))
  add('bug', 2, ERROR_TEXT.test(prose) || ERROR_TEXT.test(code) || (code !== '' && BROKEN.test(prose)))
  add('choice', 2, CHOICE.test(prose) && new Set(Array.from(prose.matchAll(CRITERIA), (m) => m[1])).size >= 2)
  for (const [reason, pattern] of ONE_POINT) add(reason, 1, pattern.test(prose))
  add('code_block', 1, own.inside.length > 200)
  // Length is one piece of evidence however it shows, so a long casual message alone never goes up.
  add('long', 1, length > 500 || (length > 200 && (prose.match(/[.!?](?=\s|$)/g)?.length ?? 0) >= 3))
  const numbered = prose.match(/(?:^|\s)[1-9]\) |(?:^|\n)[ \t]{0,4}[1-9]\. /g)?.length ?? 0
  const limits = prose.match(
    /\b(must|cannot|without|within|at most|no more than|with no|and no|sans|doit|devons|au plus|aucun)\b/g
  )
  add('constraints', 1, numbered >= 2 || (limits?.length ?? 0) >= 2)
  return { tier: score >= THRESHOLD ? 'think' : 'base', score, reasons }
}

// Numbers, dates, law, money or a comparison: a wrong verdict there is costly, so it is checked one step up.
const CAREFUL =
  /\d|[$€£%]|\b(percent|pour ?cent|hundred|thousand|million|billion|milliard|half|twice|doubl\w*|tripl\w*|moitie|law|legal|illegal|regulation|gdpr|rgpd|loi|decret|article|reglement|interdit|forbids?|require[sd]?|obligat\w+|contract|contrat|euros?|dollars?|price|prix|costs?|cout\w*|revenue|chiffre d'affaires|budget|salary|salaire|january|february|march|april|june|july|august|september|october|november|december|janvier|fevrier|mars|avril|juin|juillet|aout|septembre|octobre|novembre|decembre|yesterday|hier|last (?:year|quarter|month|week)|l'an dernier|(?:more|less|fewer) than|\w+er than|most|largest|biggest|(?:plus|moins) (?:\w+ )?que|le plus|la plus)\b/

/** The fact-check question check. `buildFactCheckClaimPrompt` puts the claim after `Claim: "`. */
export function assessClaim(prompt: string): Difficulty {
  const marker = 'Claim: "'
  const start = prompt.indexOf(marker)
  const claim = start < 0 ? '' : prompt.slice(start + marker.length, prompt.lastIndexOf('"'))
  // A claim on screen (or a slot nothing filled) cannot be judged here: keep the careful tier.
  if (!claim.trim() || claim.includes('⟦')) return { tier: 'think', score: THRESHOLD, reasons: ['careful_claim'] }
  const result = assessDifficulty(claim)
  if (!CAREFUL.test(fold(claim))) return result
  return { tier: 'think', score: Math.max(result.score, THRESHOLD), reasons: [...result.reasons, 'careful_claim'] }
}
