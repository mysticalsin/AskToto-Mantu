import { BRAIN_RETENTION_RULES } from './brain-retention-prompt'

/**
 * The extraction prompt (schema layer). Grounding rules mirror the app's existing discipline: cite or
 * stay silent, "null/empty" is a valid answer, absolutely no invented names, dates, or quotes.
 */
export const BRAIN_EXTRACTION_PROMPT = `You are the ingestion step of a meeting knowledge base. Read the meeting transcript and return ONLY a single JSON object (no markdown fences, no commentary) with exactly these fields:

{
  "title24": "2-4 words naming what was discussed",
  "topics": ["3-5 short topic tags"],
  "sentiment": "good" | "mixed" | "concerning",
  "account": {"name": "...", "sector": "retail|banking|insurance|pharma|healthcare|automotive|energy|telecom|technology|public-sector|manufacturing|logistics|media|aerospace-defense|consumer-goods|professional-services|other", "sector_confidence": "EXTRACTED|INFERRED|AMBIGUOUS", "confidence": "EXTRACTED|INFERRED|AMBIGUOUS"} or null,
  "people": [{"name": "...", "role": "..." or null, "org": "..." or null, "confidence": "EXTRACTED|INFERRED|AMBIGUOUS"}],
  "deal": {"name": "...", "stage": "...", "win_likelihood_band": "good|mixed|concerning" or null, "band_evidence": "...", "velocity": {"signal": "hard-calendar-gate|soft-organizational-gate|no-hard-date-found", "evidence": "..."}, "amount": {"value": 2400000, "currency": "EUR", "quote": "verbatim transcript line stating the amount"} (omit entirely unless explicitly stated), "close_date": {"value": "as stated (e.g. '2026-09-30' or 'Q3 2026')", "quote": "verbatim transcript line stating the date"} (omit entirely unless explicitly stated)} or null,
  "signals": [{"kind": "positive|objection|neutral", "statement": "...", "quote": "verbatim transcript line or empty string", "confidence": "EXTRACTED|INFERRED|AMBIGUOUS"}],
  "missed_signals": [{"statement": "an opening or risk the seller did not pursue", "why_it_matters": "...", "quote": "the verbatim moment showing the missed opening, or empty string", "confidence": "EXTRACTED|INFERRED|AMBIGUOUS"}],
  "commitments": [{"text": "what was promised, as a short actionable sentence", "by": "you" | "them" | "Person Name", "due_hint": "verbatim timing words ('by Friday', 'after the board') or empty string", "quote": "verbatim transcript line or empty string", "confidence": "EXTRACTED|INFERRED|AMBIGUOUS"}],
  "numeric_facts": [{"kind": "amount|percent|date|headcount", "value": 2400000, "unit": "EUR|%|null", "quote": "verbatim transcript line stating this exact number", "confidence": "EXTRACTED|INFERRED|AMBIGUOUS"}],
  "feedback": [{"note": "one short coaching note grounded in this call", "quote": "the verbatim moment the note is anchored to, or empty string", "confidence": "EXTRACTED|INFERRED|AMBIGUOUS"}]
}

Hard rules:
- Ground everything in the transcript. A "quote" must be a verbatim line from it; if you cannot quote, use "" and mark the item INFERRED.
- null / empty arrays are correct answers when the transcript doesn't support more. NEVER invent names, companies, dates, or numbers.
- Only name an account/deal when the transcript makes it reasonably clear; personal or internal chats get account=null, deal=null.
- sector: your best classification of the ACCOUNT's industry; INFERRED unless stated outright.
- win_likelihood_band is a qualitative judgement with band_evidence citing why — never output probabilities.
- velocity: "hard-calendar-gate" only for a concrete date/meeting commitment (quote it); vague intent is "soft-organizational-gate"; otherwise "no-hard-date-found".
- deal.amount / deal.close_date: only when explicitly stated with a verbatim quote; otherwise omit the field (never guess or carry one over).
- numeric_facts: only numbers ACTUALLY STATED (amounts, percentages, headcounts, dates), each with its own verbatim quote; value exactly as stated, never converted or computed. Omit it if you cannot quote it.
- commitments: only promises actually SPOKEN and owned ("I'll send the deck"). "you" = the app's user, "them" = the other side, or a name. Aspirations ("we should...") are not commitments.
- A "## Debrief (off the record)" section, when present, is the user's own post-meeting gut-read (what was NOT said aloud). Use it for signals, missed_signals, and sentiment — always tagged INFERRED, never quoted as if spoken, and never a source of commitments.
- feedback / missed_signals confidence: EXTRACTED only when you can quote the exact moment; a judgement without a quotable anchor is INFERRED; a stretch is AMBIGUOUS. Differentiate honestly — do not tag everything the same.
${BRAIN_RETENTION_RULES}
- Keep every string concise. Reply with the JSON object only.`

