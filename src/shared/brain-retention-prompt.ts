/** Retention rules inside the extraction prompt (enterprise plan D1, D2, D4, D7, D9). Kept terse because the small
 *  on-device model's context slot is tight. Advisory only: the deterministic validator in brain-retention-filter.ts
 *  is the authoritative guard and never trusts the model. */
export const BRAIN_RETENTION_RULES = `- Retention: keep business content only. Omit entirely (never paraphrase) health, religion, ethnicity, politics, union, sexual-life, genetic, biometric, criminal, pregnancy, disability, family and personal-life content, and any e-mail, phone, address or ID. Signals, missed_signals, commitments, numeric_facts and feedback without a verbatim non-empty "quote" are omitted. Interviews: job-relevant evidence only (no age, nationality, family status, appearance, accent); account and deal null.
- Add "call_type": {"category": "sales|recruiting|delivery|internal|personal|unknown", "confidence": 0-1}.`

/** Appended to the system prompt ONLY for a call that is recruiting before extraction (mode, title or label), so every
 *  other meeting keeps its prompt size on the tight on-device slot. */
export const BRAIN_RECRUITING_RULES = `
- Recruiting call: also add "recruiting": {"candidate": "name as spoken or empty", "role": "the job", "evidence": [{"kind": "skill|experience|motivation|availability|compensation|next_step", "statement": "...", "competency": "skill or empty", "quote": "verbatim line"}], "questions": [{"question": "what the interviewer asked", "topic": "what it probes", "quality": "strong|adequate|weak", "answer_quality": "strong|adequate|weak|unclear", "quote": "verbatim line"}]}. Job-relevant evidence only; every item needs its quote.`
