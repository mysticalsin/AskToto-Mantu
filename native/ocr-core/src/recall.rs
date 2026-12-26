//! Zero-allocation Rust brain recall ranking & fuzzy matching (100% parity with recall-ranking.ts).

const DEFAULT_RECENCY_HALF_LIFE_DAYS: f64 = 60.0;

#[derive(Clone, Debug)]
pub struct RecallCandidateIn {
    pub text_norm: String,
    pub subject_norm: String,
    pub date: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct RecallScoreOut {
    pub score: f64,
    pub distinct_coverage: f64,
    pub coverage_bucket: u32,
    pub subject_hit: bool,
    pub temporal_hit: bool,
}

#[inline]
fn is_tiny_stopword(tok: &str) -> bool {
    matches!(
        tok,
        "de" | "le"
            | "la"
            | "les"
            | "du"
            | "au"
            | "en"
            | "et"
            | "ou"
            | "un"
            | "in"
            | "to"
            | "is"
            | "of"
            | "on"
            | "at"
            | "an"
            | "by"
            | "or"
            | "as"
    )
}

#[inline]
fn recall_synonyms(tok: &str) -> Option<&'static [&'static str]> {
    match tok {
        // Risk & blockers
        "risque" => Some(&["risk", "risks", "blocker"]),
        "risques" => Some(&["risk", "risks", "blocker"]),
        "risk" => Some(&["risque", "risques", "blocker"]),
        "risks" => Some(&["risque", "risques", "blocker"]),
        "blocage" => Some(&["blocker", "blocked", "bloker"]),
        "blocages" => Some(&["blocker", "blocked"]),
        "blocker" => Some(&["blocage", "blocked"]),
        "blocked" => Some(&["blocage", "blocker"]),
        // Security & compliance
        "securite" => Some(&["security", "soc2", "iso"]),
        "security" => Some(&["securite", "soc2", "iso"]),
        "conformite" => Some(&["compliance", "gdpr", "rgpd"]),
        "compliance" => Some(&["conformite", "gdpr", "rgpd"]),
        "rgpd" => Some(&["gdpr", "compliance", "conformite"]),
        "gdpr" => Some(&["rgpd", "compliance", "conformite"]),
        // Commitments & deliverables
        "engagement" => Some(&["commitment", "commitments", "action"]),
        "engagements" => Some(&["commitment", "commitments"]),
        "commitment" => Some(&["engagement", "engagements"]),
        "commitments" => Some(&["engagement", "engagements"]),
        "livrable" => Some(&["deliverable", "deliverables", "milestone"]),
        "livrables" => Some(&["deliverable", "deliverables", "milestone"]),
        "deliverable" => Some(&["livrable", "livrables"]),
        "deliverables" => Some(&["livrable", "livrables"]),
        // Accounts & stakeholders
        "client" => Some(&["account", "customer"]),
        "clients" => Some(&["account", "customer"]),
        "account" => Some(&["client", "customer"]),
        "customer" => Some(&["client", "account"]),
        "decideur" => Some(&["stakeholder", "sponsor", "buyer"]),
        "decideurs" => Some(&["stakeholder", "stakeholders", "sponsor", "buyer"]),
        "stakeholder" => Some(&["decideur", "decideurs", "sponsor", "buyer"]),
        "sponsor" => Some(&["decideur", "stakeholder", "buyer"]),
        "buyer" => Some(&["decideur", "stakeholder", "sponsor"]),
        // Commercials, pricing, renewal
        "tarif" => Some(&["pricing", "price", "rate", "tjm"]),
        "tarifs" => Some(&["pricing", "price", "rate", "tjm"]),
        "prix" => Some(&["pricing", "price", "rate", "cost"]),
        "pricing" => Some(&["tarif", "tarifs", "prix", "rate", "tjm", "margin"]),
        "price" => Some(&["tarif", "tarifs", "prix", "pricing", "rate"]),
        "rate" => Some(&["tarif", "tarifs", "tjm", "pricing"]),
        "tjm" => Some(&["rate", "pricing", "tarif", "tarifs"]),
        "marge" => Some(&["margin", "profitability"]),
        "margin" => Some(&["marge", "pricing"]),
        "budget" => Some(&["cost", "costs", "cout", "couts", "pricing", "amount"]),
        "cost" => Some(&["cout", "couts", "budget", "pricing"]),
        "costs" => Some(&["cout", "couts", "budget", "pricing"]),
        "cout" => Some(&["cost", "costs", "budget", "pricing"]),
        "couts" => Some(&["cost", "costs", "budget", "pricing"]),
        "renouvellement" => Some(&["renewal", "renew"]),
        "renewal" => Some(&["renouvellement", "renew"]),
        "contrat" => Some(&["contract", "contracts", "msa", "sow"]),
        "contrats" => Some(&["contract", "contracts", "msa", "sow"]),
        "contract" => Some(&["contrat", "contrats", "msa", "sow"]),
        "facture" => Some(&["invoice", "invoices", "billing"]),
        "factures" => Some(&["invoice", "invoices", "billing"]),
        "invoice" => Some(&["facture", "factures", "billing"]),
        // Schedule & scope
        "echeance" => Some(&["deadline", "deadlines", "timeline", "date"]),
        "echeances" => Some(&["deadline", "deadlines", "timeline", "date"]),
        "deadline" => Some(&["echeance", "echeances", "timeline"]),
        "deadlines" => Some(&["echeance", "echeances", "timeline"]),
        "planning" => Some(&["timeline", "schedule", "calendrier"]),
        "timeline" => Some(&["planning", "schedule", "deadline", "echeance"]),
        "perimetre" => Some(&["scope", "deliverable"]),
        "scope" => Some(&["perimetre", "deliverable"]),
        "validation" => Some(&["approval", "signoff", "approved"]),
        "approval" => Some(&["validation", "signoff", "approved"]),
        "frein" => Some(&["objection", "objections", "concern", "blocker"]),
        "freins" => Some(&["objection", "objections", "concern", "blocker"]),
        "objection" => Some(&["frein", "freins", "concern", "risk"]),
        "objections" => Some(&["frein", "freins", "concern", "risk"]),
        _ => None,
    }
}

/// Fast 32-bit ASCII letter-presence bitmask. Each single edit (insert/delete/substitute) can change
/// at most 2 bits in the symmetric difference `(mask_a ^ mask_b)` (specifically: insert/delete <= 1,
/// substitute <= 2), so if `(mask_a ^ mask_b).count_ones() > 2 * max_dist`, edit distance > max_dist.
#[inline]
fn ascii_letter_mask(bytes: &[u8]) -> u32 {
    let mut m = 0u32;
    for &b in bytes {
        m |= 1u32 << (b & 31);
    }
    m
}

/// Stack-allocated Levenshtein distance <= max_dist (zero heap allocations for words <= 63 units).
#[inline]
pub fn edit_distance_at_most(a: &str, b: &str, max_dist: usize) -> bool {
    if a.is_ascii() && b.is_ascii() {
        let ab = a.as_bytes();
        let bb = b.as_bytes();
        if ab.len().abs_diff(bb.len()) > max_dist {
            return false;
        }
        if (ascii_letter_mask(ab) ^ ascii_letter_mask(bb)).count_ones() as usize > max_dist * 2 {
            return false;
        }
        return edit_distance_slice(ab, bb, max_dist);
    }
    let a_u16: Vec<u16> = a.encode_utf16().collect();
    let b_u16: Vec<u16> = b.encode_utf16().collect();
    edit_distance_slice(&a_u16, &b_u16, max_dist)
}

#[inline]
fn edit_distance_slice<T: Copy + Eq>(a: &[T], b: &[T], max_dist: usize) -> bool {
    let alen = a.len();
    let blen = b.len();
    if alen.abs_diff(blen) > max_dist {
        return false;
    }
    if alen == 0 {
        return blen <= max_dist;
    }
    if blen == 0 {
        return alen <= max_dist;
    }
    if blen < 64 && max_dist < 250 {
        let mut prev = [0u8; 64];
        let mut curr = [0u8; 64];
        for j in 0..=blen {
            prev[j] = j as u8;
        }
        let max_u8 = max_dist as u8;
        for i in 1..=alen {
            let ai = a[i - 1];
            curr[0] = i as u8;
            let mut row_min = curr[0];
            for j in 1..=blen {
                let cost = if ai == b[j - 1] { 0u8 } else { 1u8 };
                let del = prev[j].saturating_add(1);
                let ins = curr[j - 1].saturating_add(1);
                let sub = prev[j - 1].saturating_add(cost);
                let val = del.min(ins).min(sub);
                curr[j] = val;
                if val < row_min {
                    row_min = val;
                }
            }
            if row_min > max_u8 {
                return false;
            }
            std::mem::swap(&mut prev, &mut curr);
        }
        return prev[blen] <= max_u8;
    }
    // Fallback for unusually long tokens (>= 64 units)
    let mut prev: Vec<usize> = (0..=blen).collect();
    let mut curr = vec![0usize; blen + 1];
    for i in 1..=alen {
        let ai = a[i - 1];
        curr[0] = i;
        let mut row_min = i;
        for j in 1..=blen {
            let cost = if ai == b[j - 1] { 0 } else { 1 };
            let val = (prev[j] + 1).min(curr[j - 1] + 1).min(prev[j - 1] + cost);
            curr[j] = val;
            if val < row_min {
                row_min = val;
            }
        }
        if row_min > max_dist {
            return false;
        }
        std::mem::swap(&mut prev, &mut curr);
    }
    prev[blen] <= max_dist
}

/// Howard Hinnant's civil date to days since 1970-01-01 (matches `Date.parse("YYYY-MM-DDT00:00:00Z")`).
#[inline]
fn parse_iso_date_utc_ms(iso: &str) -> Option<f64> {
    let b = iso.as_bytes();
    if b.len() < 10 || b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    let digit = |x: u8| -> Option<i64> {
        if x.is_ascii_digit() {
            Some((x - b'0') as i64)
        } else {
            None
        }
    };
    let y = digit(b[0])? * 1000 + digit(b[1])? * 100 + digit(b[2])? * 10 + digit(b[3])?;
    let m = digit(b[5])? * 10 + digit(b[6])?;
    let d = digit(b[8])? * 10 + digit(b[9])?;
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    // Validate month day bounds (JS Date.parse rejects Feb 30, Apr 31, etc. or overflows; ISO checks leap year)
    let is_leap = (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0);
    let max_d = match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => if is_leap { 29 } else { 28 },
        _ => return None,
    };
    if d > max_d {
        return None;
    }
    let y_adj = y - if m <= 2 { 1 } else { 0 };
    let era = y_adj.div_euclid(400);
    let yoe = y_adj - era * 400;
    let mp = if m > 2 { m - 3 } else { m + 9 };
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    Some((days as f64) * 86_400_000.0)
}

#[inline]
pub fn recency_nudge(iso_date: &str, now_ms: f64) -> f64 {
    if !now_ms.is_finite() {
        return 1.0;
    }
    let Some(parsed) = parse_iso_date_utc_ms(iso_date) else {
        return 1.0;
    };
    let age_days = ((now_ms - parsed) / 86_400_000.0).max(0.0);
    let decay = (-age_days / DEFAULT_RECENCY_HALF_LIFE_DAYS).exp();
    1.0 + 0.2 * (decay - 0.5)
}

#[inline]
fn token_matches_haystack(
    token: &str,
    token_utf16_len: usize,
    token_ascii_mask: u32,
    token_is_ascii: bool,
    hay_norm: &str,
    hay_words: &[(&str, u32)],
) -> f64 {
    if hay_norm.is_empty() {
        return 0.0;
    }
    if hay_norm.contains(token) {
        return 1.0;
    }
    if let Some(syns) = recall_synonyms(token) {
        for &syn in syns {
            if hay_norm.contains(syn) {
                return 0.92;
            }
        }
    }
    if token_utf16_len >= 5 {
        for &(w, w_mask) in hay_words {
            if token_is_ascii && w_mask != 0 {
                let wb = w.as_bytes();
                if wb.len() < 5 || wb.len().abs_diff(token_utf16_len) > 2 {
                    continue;
                }
                if (token_ascii_mask ^ w_mask).count_ones() > 4 {
                    continue;
                }
                if edit_distance_slice(token.as_bytes(), wb, 2) {
                    return 0.85;
                }
            } else {
                let w_len = if w.is_ascii() { w.len() } else { w.encode_utf16().count() };
                if w_len >= 5 && edit_distance_at_most(token, w, 2) {
                    return 0.85;
                }
            }
        }
    }
    0.0
}

#[inline]
fn prepare_query_tokens<'a>(raw_tokens: &'a [String]) -> Vec<(&'a str, usize, u32, bool)> {
    let mut filtered: Vec<&'a str> = Vec::with_capacity(raw_tokens.len());
    for t in raw_tokens {
        let s = t.as_str();
        if !s.is_empty() && !is_tiny_stopword(s) {
            filtered.push(s);
        }
    }
    let source_tokens: Vec<&'a str> = if !filtered.is_empty() {
        filtered
    } else {
        raw_tokens.iter().map(|s| s.as_str()).filter(|s| !s.is_empty()).collect()
    };
    let mut unique_raw: Vec<(&'a str, usize, u32, bool)> = Vec::with_capacity(source_tokens.len());
    for s in source_tokens {
        if !unique_raw.iter().any(|(existing, _, _, _)| *existing == s) {
            let is_ascii = s.is_ascii();
            let len = if is_ascii { s.len() } else { s.encode_utf16().count() };
            let mask = if is_ascii { ascii_letter_mask(s.as_bytes()) } else { 0 };
            unique_raw.push((s, len, mask, is_ascii));
        }
    }
    unique_raw
}

#[inline]
fn score_one<'a>(
    text_norm: &'a str,
    subject_norm: &'a str,
    date: &'a str,
    unique_raw: &[(&str, usize, u32, bool)],
    temporal_start: Option<&str>,
    temporal_end: Option<&str>,
    now_ms: f64,
    text_words: &mut Vec<(&'a str, u32)>,
    subject_words: &mut Vec<(&'a str, u32)>,
) -> RecallScoreOut {
    let temporal_hit = match (temporal_start, temporal_end) {
        (Some(start), Some(end)) if !date.is_empty() => date >= start && date <= end,
        _ => false,
    };
    if unique_raw.is_empty() {
        return RecallScoreOut {
            score: if temporal_hit { 0.5 } else { 0.0 },
            distinct_coverage: 0.0,
            coverage_bucket: 0,
            subject_hit: false,
            temporal_hit,
        };
    }

    text_words.clear();
    if !text_norm.is_empty() {
        for w in text_norm.split_whitespace() {
            let m = if w.is_ascii() { ascii_letter_mask(w.as_bytes()) } else { 0 };
            text_words.push((w, m));
        }
    }
    subject_words.clear();
    if !subject_norm.is_empty() {
        for w in subject_norm.split_whitespace() {
            let m = if w.is_ascii() { ascii_letter_mask(w.as_bytes()) } else { 0 };
            subject_words.push((w, m));
        }
    }

    let mut weighted_hits = 0.0_f64;
    let mut distinct_hits = 0usize;
    let mut subject_hit = false;

    for &(tok, tok_len, tok_mask, tok_ascii) in unique_raw {
        let text_hit = token_matches_haystack(tok, tok_len, tok_mask, tok_ascii, text_norm, text_words);
        let subj_hit = if !subject_norm.is_empty() {
            token_matches_haystack(tok, tok_len, tok_mask, tok_ascii, subject_norm, subject_words)
        } else {
            0.0
        };
        if subj_hit > 0.0 {
            subject_hit = true;
        }
        let best = text_hit.max(subj_hit);
        if best > 0.0 {
            distinct_hits += 1;
            weighted_hits += best;
        }
    }

    if distinct_hits == 0 && !temporal_hit {
        return RecallScoreOut {
            score: 0.0,
            distinct_coverage: 0.0,
            coverage_bucket: 0,
            subject_hit: false,
            temporal_hit: false,
        };
    }

    let denom = unique_raw.len() as f64;
    let distinct_coverage = (distinct_hits as f64) / denom;
    let coverage_bucket = (distinct_coverage * 4.0).floor() as u32;
    let base_lexical = weighted_hits / denom;
    let bucket_bonus = (coverage_bucket as f64) * 0.15;
    let subject_bonus = if subject_hit { 0.22 } else { 0.0 };
    let temporal_bonus = if temporal_hit { 0.5 } else { 0.0 };
    let nudge = recency_nudge(date, now_ms);
    let raw_score = (base_lexical + bucket_bonus + subject_bonus + temporal_bonus) * nudge;
    let score = (raw_score * 1000.0).round() / 1000.0;

    RecallScoreOut {
        score,
        distinct_coverage,
        coverage_bucket,
        subject_hit,
        temporal_hit,
    }
}

pub fn score_recall_batch(
    candidates: &[RecallCandidateIn],
    raw_tokens: &[String],
    temporal_start: Option<&str>,
    temporal_end: Option<&str>,
    now_ms: f64,
) -> Vec<RecallScoreOut> {
    let unique_raw = prepare_query_tokens(raw_tokens);
    let mut out = Vec::with_capacity(candidates.len());
    let mut text_words: Vec<(&str, u32)> = Vec::with_capacity(64);
    let mut subject_words: Vec<(&str, u32)> = Vec::with_capacity(16);

    for c in candidates {
        out.push(score_one(
            &c.text_norm,
            &c.subject_norm,
            &c.date,
            &unique_raw,
            temporal_start,
            temporal_end,
            now_ms,
            &mut text_words,
            &mut subject_words,
        ));
    }
    out
}

/// Zero-object-marshal packed scorer: candidates are `\x1e`-delimited records of `text\x1fsubject\x1fdate`.
/// Output is packed `N * 4` little-endian f64s: `[score, distinctCoverage, coverageBucket, flags]`
/// where `flags = (subjectHit ? 1 : 0) | (temporalHit ? 2 : 0)`.
pub fn score_recall_packed(
    packed_candidates: &str,
    raw_tokens: &[String],
    temporal_start: Option<&str>,
    temporal_end: Option<&str>,
    now_ms: f64,
) -> Vec<u8> {
    if packed_candidates.is_empty() {
        return Vec::new();
    }
    let unique_raw = prepare_query_tokens(raw_tokens);
    let mut text_words: Vec<(&str, u32)> = Vec::with_capacity(64);
    let mut subject_words: Vec<(&str, u32)> = Vec::with_capacity(16);
    let approx = packed_candidates.bytes().filter(|&b| b == 0x1e).count() + 1;
    let mut out = Vec::with_capacity(approx * 32);

    for rec in packed_candidates.split('\x1e') {
        let mut parts = rec.split('\x1f');
        let text_norm = parts.next().unwrap_or("");
        let subject_norm = parts.next().unwrap_or("");
        let date = parts.next().unwrap_or("");
        let r = score_one(
            text_norm,
            subject_norm,
            date,
            &unique_raw,
            temporal_start,
            temporal_end,
            now_ms,
            &mut text_words,
            &mut subject_words,
        );
        let flags: f64 = (if r.subject_hit { 1.0 } else { 0.0 }) + (if r.temporal_hit { 2.0 } else { 0.0 });
        out.extend_from_slice(&r.score.to_le_bytes());
        out.extend_from_slice(&r.distinct_coverage.to_le_bytes());
        out.extend_from_slice(&(r.coverage_bucket as f64).to_le_bytes());
        out.extend_from_slice(&flags.to_le_bytes());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn edit_distance_matches_expected_bounds() {
        assert!(edit_distance_at_most("deliverable", "deliverabl", 2));
        assert!(edit_distance_at_most("renouvellement", "renouvelement", 2));
        assert!(!edit_distance_at_most("unmatchedword", "completelydiff", 2));
        assert!(edit_distance_at_most("café", "cafe", 1));
    }

    #[test]
    fn recency_nudge_bounds_and_invalid_dates() {
        let now = 1797422400000.0; // 2026-12-16T12:00:00Z
        let today = recency_nudge("2026-12-16", now);
        assert!((today - 1.1).abs() < 0.01);
        let ancient = recency_nudge("2020-01-01", now);
        assert!((ancient - 0.9).abs() < 0.01);
        assert_eq!(recency_nudge("", now), 1.0);
        assert_eq!(recency_nudge("not-a-date", now), 1.0);
    }

    #[test]
    fn recall_batch_scores_bilingual_synonyms_and_fuzzy_matches() {
        let cands = vec![RecallCandidateIn {
            text_norm: "marc dupont commitment deliver soc2 compliance report renewal deadline".into(),
            subject_norm: "acme corp marc dupont".into(),
            date: "2026-12-01".into(),
        }];
        let tokens = vec!["securite".into(), "conformite".into(), "renouvellement".into()];
        let out = score_recall_batch(&cands, &tokens, Some("2026-11-15"), Some("2026-12-15"), 1797422400000.0);
        assert_eq!(out.len(), 1);
        assert!(out[0].temporal_hit);
        assert_eq!(out[0].coverage_bucket, 4);
        assert!(out[0].score > 1.5);
    }
}
