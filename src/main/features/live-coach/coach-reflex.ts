/**
 * coach-reflex.ts: sub-2ms deterministic live-call reflex analyzer (EN + FR).
 *
 * Strictly grounded in spoken transcript lines (no emotion/attentiveness inference, EU AI Act Art. 5(1)(f)).
 * Supplements `createCoachAnalyzeFn` when the LLM returns empty insights or fails/times out on a high-signal
 * moment (pricing/competitor/security/timeline/authority objection or explicit commitment) so the operator
 * never misses a time-critical reframe or follow-up capture.
 */
import type { CoachAnalyzeRequest, CoachModelOutput } from '@shared/live-coach/analysis'
import type { GroundedFact } from './coach-brain-context'

type ReflexInsight = NonNullable<CoachModelOutput['insights']>[number]
type ReflexCapture = CoachModelOutput['captures'][number]

interface ObjectionPattern {
  readonly id: string
  readonly kind: 'objection' | 'risk' | 'next-move'
  readonly re: RegExp
  readonly sayEn: string
  readonly sayFr: string
  readonly whyEn: string
  readonly whyFr: string
  readonly confidence: number
}

const OBJECTION_PATTERNS: readonly ObjectionPattern[] = [
  {
    id: 'pricing',
    kind: 'objection',
    re: /\b(too expensive|over budget|out of budget|price is high|cheaper|discount|rate card|lower the price|trop cher|hors budget|tarif|remise|co[uû]t [eé]lev[eé])\b/i,
    sayEn: 'If we tie scope to the highest-ROI deliverable first, what budget band makes this an easy yes?',
    sayFr: 'Si on cible d abord le livrable au meilleur ROI, quelle enveloppe budgetaire rend la decision simple ?',
    whyEn: 'Pricing pushback surfaced; anchor on value and narrow scope to fit budget.',
    whyFr: 'Objection prix detectee; recadrer sur le ROI et le perimetre prioritaire.',
    confidence: 0.86
  },
  {
    id: 'competitor',
    kind: 'objection',
    re: /\b(accenture|capgemini|alten|sopra|deloitte|mckinsey|bcg|wavestone|cognizant|infosys|other vendor|another vendor|competitor|comparing offers|concurrent|autre prestataire|autre cabinet)\b/i,
    sayEn: 'What specific delivery capability or speed gap are you hoping we outperform them on?',
    sayFr: 'Sur quel point precis de delivery ou de vitesse attendez-vous qu on fasse la difference ?',
    whyEn: 'Competitor mentioned; surface their real selection criteria before pitching.',
    whyFr: 'Concurrent mentionne; clarifier le critere decisif avant de repondre.',
    confidence: 0.87
  },
  {
    id: 'security',
    kind: 'objection',
    re: /\b(gdpr|rgpd|soc\s*2|iso\s*27001|ai act|security review|data residency|on-?premise|confidentiality|infosec|dpa|s[eé]curit[eé]|conformit[eé]|h[eé]bergement)\b/i,
    sayEn: 'Let us loop your security lead in with our compliance pack today so infosec never blocks timeline.',
    sayFr: 'Partageons notre dossier conformite a votre equipe securite des aujourd hui pour eviter tout blocage.',
    whyEn: 'Security or compliance gate raised; engage infosec early in parallel.',
    whyFr: 'Point securite ou conformite souleve; engager la validation en parallele.',
    confidence: 0.88
  },
  {
    id: 'authority',
    kind: 'risk',
    re: /\b(check with my boss|ask my manager|procurement|legal needs to|board approval|steering committee|sign[- ]?off|not my decision|voir avec ma direction|achats|comit[eé]|validation interne)\b/i,
    sayEn: 'Who else needs to sign off, and what one number or proof point will they ask for first?',
    sayFr: 'Qui d autre doit valider, et quel chiffre ou preuve vont-ils demander en premier ?',
    whyEn: 'Additional decision-maker surfaced; map buying committee and proof needs.',
    whyFr: 'Autre decideur mentionne; identifier le comite et ses criteres.',
    confidence: 0.85
  },
  {
    id: 'timeline',
    kind: 'next-move',
    re: /\b(next quarter|not right now|maybe later|revisit in|on hold|pushed back|too busy right now|pas prioritaire|plus tard|en pause|trimestre prochain|d[eé]cal[eé])\b/i,
    sayEn:
      'What concrete milestone or trigger would make this worth revisiting, and when should we lock a 15-min check?',
    sayFr: 'Quel jalon concret declencherait le projet, et quand cale-t-on un point de 15 min ?',
    whyEn: 'Timeline stall detected; lock a concrete trigger date instead of a vague follow-up.',
    whyFr: 'Report detecte; fixer un declencheur concret et une date de point.',
    confidence: 0.84
  }
]

const COMMITMENT_RE =
  /\b(i(?:'ll| will) send|i(?:'ll| will) share|i(?:'ll| will) follow up|we(?:'ll| will) send|we(?:'ll| will) deliver|we(?:'ll| will) prepare|by (?:monday|tuesday|wednesday|thursday|friday|tomorrow|next week|end of week)|je vous envoie|je vais envoyer|on vous envoie|on partage|d['’]ici (?:lundi|mardi|mercredi|jeudi|vendredi|demain|la semaine prochaine))\b/i

const FRENCH_HINT_RE =
  /\b(nous|vous|avec|pour|dans|sur|pas|mais|tr[eè]s|projet|budget|merci|bonjour|d['’]accord|aujourd['’]hui)\b/i

function extractEvidenceQuote(text: string): string | null {
  const clean = text.replace(/\s+/g, ' ').trim()
  const words = clean.split(' ').filter(Boolean)
  if (words.length < 4) return null
  for (let start = 0; start <= words.length - 4; start++) {
    let quote = words[start]
    if (quote.length > 140) continue
    let count = 1
    for (let end = start + 1; end < words.length && count < 18; end++) {
      const next = `${quote} ${words[end]}`
      if (next.length > 140) break
      quote = next
      count += 1
    }
    if (count >= 4) return quote
  }
  return null
}

function looksFrench(text: string): boolean {
  return FRENCH_HINT_RE.test(text)
}

function compactCaptureText(text: string): string {
  const words = text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean)
  return words.slice(0, 10).join(' ').slice(0, 96)
}

function matchFactAnswer(
  lineText: string,
  facts: readonly GroundedFact[]
): { fact: GroundedFact; quote: string } | null {
  if (!lineText.includes('?') || facts.length === 0) return null
  const quote = extractEvidenceQuote(lineText)
  if (!quote) return null
  const tokens = lineText
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4)
  if (tokens.length < 2) return null
  let best: { fact: GroundedFact; score: number } | null = null
  for (const fact of facts) {
    const hay = fact.text.toLowerCase()
    let hits = 0
    for (const tok of tokens) {
      if (hay.includes(tok)) hits += 1
    }
    if (hits >= 2 && (!best || hits > best.score)) {
      best = { fact, score: hits }
    }
  }
  return best ? { fact: best.fact, quote } : null
}

/**
 * Deterministic sub-2ms reflex pass over the latest spoken lines and grounded Brain/Intel facts.
 * Never invents quotes or numbers; every insight carries a verbatim >= 4-word `evidenceQuote`.
 */
export function buildInstantCoachReflex(
  request: Pick<CoachAnalyzeRequest, 'lines'>,
  facts: readonly GroundedFact[] = []
): CoachModelOutput {
  const recent = request.lines.slice(-6)
  const insights: ReflexInsight[] = []
  const captures: ReflexCapture[] = []
  const seenObjections = new Set<string>()

  // Scan latest 'them' lines first (newest first) for grounded fact answers or high-signal objections.
  for (let i = recent.length - 1; i >= 0 && insights.length < 2; i--) {
    const line = recent[i]
    if (!line || line.speaker !== 'them') continue
    const quote = extractEvidenceQuote(line.text)
    if (!quote) continue

    const factMatch = matchFactAnswer(line.text, facts)
    if (factMatch && insights.length < 2) {
      const snippet = factMatch.fact.text
        .replace(/[\u2014\u2013]/g, ', ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 136)
      if (snippet.length >= 12) {
        insights.push({
          kind: 'answer',
          say: snippet,
          why: `Grounded in ${factMatch.fact.source.slice(0, 60)}.`.slice(0, 120),
          evidenceQuote: factMatch.quote,
          sourceRef: factMatch.fact.ref,
          confidence: 0.89
        })
        continue
      }
    }

    const fr = looksFrench(line.text)
    for (const pat of OBJECTION_PATTERNS) {
      if (seenObjections.has(pat.id) || insights.length >= 2) continue
      if (pat.re.test(line.text)) {
        seenObjections.add(pat.id)
        insights.push({
          kind: pat.kind,
          say: fr ? pat.sayFr : pat.sayEn,
          why: fr ? pat.whyFr : pat.whyEn,
          evidenceQuote: quote,
          confidence: pat.confidence
        })
        break
      }
    }
  }

  // Capture explicit commitments from either speaker (newest first, capped at 2).
  for (let i = recent.length - 1; i >= 0 && captures.length < 2; i--) {
    const line = recent[i]
    if (!line || !COMMITMENT_RE.test(line.text)) continue
    const quote = extractEvidenceQuote(line.text)
    if (!quote) continue
    captures.push({
      kind: 'commitment',
      text: compactCaptureText(line.text),
      quote,
      by: line.speaker === 'you' ? 'you' : 'them'
    })
  }

  return { checklist: [], captures, insights }
}

/**
 * Merges LLM coach output with deterministic reflex output without ever overriding LLM insights:
 * - If LLM already produced insights, keep LLM insights untouched.
 * - If LLM returned 0 insights, fill up to 1-2 grounded reflex insights.
 * - Append any reflex commitment captures not already represented in LLM captures.
 */
export function mergeCoachReflex(llm: CoachModelOutput | null, reflex: CoachModelOutput): CoachModelOutput | null {
  const reflexInsights = reflex.insights ?? []
  if (!llm) {
    return reflexInsights.length > 0 || reflex.captures.length > 0 ? reflex : null
  }
  const existingCaptureQuotes = new Set(llm.captures.map((c) => c.quote.toLowerCase()))
  const mergedCaptures = [
    ...llm.captures,
    ...reflex.captures.filter((c) => !existingCaptureQuotes.has(c.quote.toLowerCase()))
  ].slice(0, 8)
  const llmInsights = llm.insights ?? []
  const mergedInsights = llmInsights.length > 0 ? llmInsights : reflexInsights.slice(0, 2)
  return {
    checklist: llm.checklist,
    captures: mergedCaptures,
    insights: mergedInsights
  }
}
