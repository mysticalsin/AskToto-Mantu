//! Hindsight-inspired Biomimetic Memory Engine in zero-dependency native Rust.
//!
//! Inspired by `hindsightai/hindsight` (`hindsight_api/engine/search/{fusion,recall_boost,
//! bm25_term_selection,temporal_extraction,retrieval}.py`, `causal_links.py`, and
//! `consolidation/prompts.py`).
//!
//! Architecture:
//! 1. Four biomimetic memory networks compiled from the verified brain partition:
//!    - `world`        (objective entity facts, roles, amounts, stages, relations)
//!    - `experience`   (commitments, risks, win/loss reasons, decisions, meeting takeaways)
//!    - `observation`  (auto-consolidated, deduplicated beliefs with proof_count, temporal span,
//!                      and bracketed evolution history `(YYYY-MM-DD: prior value)`)
//!    - `mental_model` (pre-compiled standing per-entity executive briefs for O(1) recall)
//! 2. Four pre-indexed retrieval arms:
//!    - Arm 1: IDF-selective Okapi BM25 inverted index (drops high-df terms to stay O(postings))
//!    - Arm 2: Sparse character-trigram + multilingual concept semantic vector index
//!    - Arm 3: Typed graph spreading activation (`entity`, `temporal`, `causal` 2-hop links)
//!    - Arm 4: Native temporal constraint parser + O(log N) binary-searched date-window arm
//! 3. Hindsight Reciprocal Rank Fusion (`1 / (60 + rank)`) + Rank-Space Strategy Boosting
//!    (`1 / (60 + rank / divisor)`) + cross-signal reranking + Memory Defense secret scrubbing.

use crate::json::Json;
use crate::ontology::{normalize_name, AttributeReading, CompiledOntology};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::time::Instant;

const RRF_K: f64 = 60.0;
const BM25_K1: f64 = 1.2;
const BM25_B: f64 = 0.75;
const MAX_BM25_TERMS: usize = 12;
const MAX_BM25_DOC_FREQ_RATIO: f64 = 0.85;
const MAX_ARM_CANDIDATES: usize = 64;
const MAX_ENTITY_GROUP_LINK_FANOUT: usize = 18;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MemoryNetwork {
    World,
    Experience,
    Observation,
    MentalModel,
}

impl MemoryNetwork {
    pub fn as_str(self) -> &'static str {
        match self {
            MemoryNetwork::World => "world",
            MemoryNetwork::Experience => "experience",
            MemoryNetwork::Observation => "observation",
            MemoryNetwork::MentalModel => "mental_model",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LinkKind {
    Entity,
    Temporal,
    Causal,
}

#[derive(Debug, Clone)]
pub struct MemoryUnit {
    pub id: String,
    pub network: MemoryNetwork,
    pub subject_id: String,
    pub subject_label: String,
    pub subject_kind: String,
    pub attribute_key: String,
    pub text: String,
    pub date_str: String,
    pub occurred_day: Option<i32>,
    pub proof_count: usize,
    pub certified: bool,
    pub source_files: Vec<String>,
    pub entity_ids: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct CausalLink {
    pub from_unit: usize,
    pub to_unit: usize,
    pub relation: &'static str, // "caused_by" | "enables" | "blocks" | "mitigates"
    pub description: String,
}

#[derive(Debug, Clone)]
pub struct HindsightBank {
    pub units: Vec<MemoryUnit>,
    /// Inverted BM25 index: token -> Vec<(unit_idx, term_freq)>
    bm25_postings: HashMap<String, Vec<(u32, u16)>>,
    doc_lens: Vec<u16>,
    avg_doc_len: f64,
    /// Inverted sparse semantic index (char 3-grams + multilingual concept tags): feature -> Vec<(unit_idx, weight)>
    semantic_postings: HashMap<String, Vec<(u32, f32)>>,
    doc_sem_norms: Vec<f32>,
    /// Typed graph adjacency: unit_idx -> Vec<(neighbor_idx, weight, LinkKind)>
    adjacency: Vec<Vec<(u32, f32, LinkKind)>>,
    /// Entity ID -> unit indices mentioning that entity
    entity_to_units: HashMap<String, Vec<u32>>,
    /// Entity ID -> index of its pre-compiled standing MentalModel unit
    mental_model_by_entity: HashMap<String, u32>,
    /// Pre-indexed token -> candidate entity indices for O(1) entity lookup (no O(N) scan per query!)
    entity_label_index: HashMap<String, Vec<usize>>,
    /// Pre-normalized (entity_id, norm_label, norm_aliases) matching compiled.nodes order
    entity_norm_labels: Vec<(String, String, Vec<String>)>,
    /// Sorted (epoch_day, unit_idx) for O(log N) temporal window search
    temporal_index: Vec<(i32, u32)>,
    /// Derived causal links for reflection / explainability
    pub causal_links: Vec<CausalLink>,
    pub build_ms: f64,
}

#[derive(Debug, Clone)]
pub struct TemporalConstraint {
    pub start_day: i32,
    pub end_day: i32,
    pub label: String,
}

#[derive(Debug, Clone)]
pub struct RecalledItem {
    pub id: String,
    pub network: String,
    pub subject_id: String,
    pub subject_label: String,
    pub attribute_key: String,
    pub text: String,
    pub date: String,
    pub proof_count: usize,
    pub score: f64,
    pub rrf_score: f64,
    pub arms: Vec<String>,
    pub source_files: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct HindsightRecallResult {
    pub items: Vec<RecalledItem>,
    pub mental_models: Vec<RecalledItem>,
    pub observations: Vec<RecalledItem>,
    pub causal_chains: Vec<String>,
    pub join_paths: Vec<String>,
    pub temporal_window: Option<String>,
    pub strategy_boosts: Vec<String>,
    pub context_block: String,
    pub recall_ms: f64,
    pub total_units: usize,
}

// ── Memory Defense: fast zero-dependency secret/token scrubber ────────────────────────────────

pub fn scrub_secrets(input: &str) -> String {
    if !input.contains("sk-")
        && !input.contains("ghp_")
        && !input.contains("gho_")
        && !input.contains("xoxb-")
        && !input.contains("AKIA")
        && !input.contains("Bearer ")
        && !input.contains("PRIVATE KEY")
    {
        return input.to_string();
    }
    if input.contains("-----BEGIN") && input.contains("PRIVATE KEY") {
        return "[REDACTED:private_key]".to_string();
    }
    let mut out = Vec::new();
    let mut prev_bearer = false;
    for tok in input.split_whitespace() {
        if prev_bearer {
            out.push("[REDACTED:bearer_token]".to_string());
            prev_bearer = false;
            continue;
        }
        if tok.eq_ignore_ascii_case("bearer") {
            out.push("Bearer".to_string());
            prev_bearer = true;
            continue;
        }
        if tok.starts_with("sk-") && tok.len() >= 18 {
            out.push("[REDACTED:api_key]".to_string());
        } else if (tok.starts_with("ghp_") || tok.starts_with("gho_")) && tok.len() >= 16 {
            out.push("[REDACTED:github_token]".to_string());
        } else if tok.starts_with("xoxb-") && tok.len() >= 16 {
            out.push("[REDACTED:slack_token]".to_string());
        } else if tok.starts_with("AKIA") && tok.len() >= 16 {
            out.push("[REDACTED:aws_key]".to_string());
        } else {
            out.push(tok.to_string());
        }
    }
    out.join(" ")
}

// ── Multilingual Concept Normalization (EN / FR / ES / PT / DE) ───────────────────────────────

fn concept_tags_for_token(tok: &str) -> &'static [&'static str] {
    match tok {
        // Pricing / Budget / Commercial
        "price" | "pricing" | "budget" | "cost" | "costs" | "discount" | "rate" | "rates"
        | "tco" | "amount" | "value" | "contract" | "quote" | "quoted" | "fee" | "fees"
        | "margin" | "eur" | "usd" | "prix" | "tarif" | "tarifs" | "cout" | "remise"
        | "montant" | "devis" | "precio" | "presupuesto" | "descuento" | "preco" | "orcamento"
        | "preis" | "rabatt" | "procurement" | "objection" | "objections" | "pushback" => {
            &["_c_pricing"]
        }
        // Risks / Blockers / Delays / Slips
        "risk" | "risks" | "blocker" | "blockers" | "blocked" | "blocks" | "delay" | "delayed"
        | "slip" | "slipped" | "stall" | "stalled" | "issue" | "issues" | "problem" | "concern"
        | "concerns" | "threat" | "risque" | "risques" | "blocage" | "blocages" | "retard"
        | "probleme" | "riesgo" | "bloqueo" | "risco" | "bloqueio" | "risiko" | "verlust"
        | "loss" | "churn" | "cancel" => &["_c_risk"],
        // Security / Compliance / Privacy
        "security" | "cyber" | "cybersecurity" | "soc2" | "iso27001" | "iso" | "compliance"
        | "residency" | "gdpr" | "rgpd" | "audit" | "ciso" | "signoff" | "securite"
        | "conformite" | "seguridad" | "seguranca" | "sicherheit" | "privacy" | "governance" => {
            &["_c_security"]
        }
        // Commitments / Deliverables / Actions
        "commitment" | "commitments" | "committed" | "promise" | "promised" | "owes" | "owe"
        | "deliverable" | "deliverables" | "action" | "actions" | "followup" | "addendum"
        | "deliver" | "send" | "livrable" | "livrables" | "engagement" | "promesse"
        | "compromiso" | "entregavel" | "zusage" => &["_c_commitment"],
        // Contradictions / Conflicts
        "contradiction" | "contradictions" | "conflict" | "conflicting" | "discrepancy"
        | "mismatch" | "inconsistent" | "conflit" | "conflicto" | "widerspruch" => {
            &["_c_contradiction"]
        }
        // Wins / Expansion / Endorsement
        "win" | "wins" | "won" | "strength" | "renewal" | "renew" | "expansion" | "expanded"
        | "endorsement" | "sponsor" | "champion" | "advocate" | "nps" | "praised" | "approved" => {
            &["_c_win"]
        }
        // Causal / Root Cause
        "why" | "cause" | "caused" | "because" | "reason" | "reasons" | "root" | "driven"
        | "due" | "pourquoi" | "raison" | "porque" | "warum" | "ursache" => &["_c_causal"],
        // Brief / Synthesis / Overview
        "brief" | "briefing" | "summary" | "summarize" | "overview" | "everything" | "prepare"
        | "prep" | "dossier" | "resume" | "resumer" | "synthese" | "resumen" | "resumo" => {
            &["_c_brief"]
        }
        // Cloud / Transformation / ERP
        "cloud" | "migration" | "finops" | "infrastructure" | "aws" | "azure" => &["_c_cloud"],
        "erp" | "sap" | "s4hana" | "modernization" => &["_c_erp"],
        _ => &[],
    }
}

fn is_bm25_stopword(tok: &str) -> bool {
    matches!(
        tok,
        "the" | "and" | "for" | "with" | "from" | "that" | "this" | "what" | "who" | "when"
            | "where" | "which" | "how" | "are" | "was" | "were" | "have" | "has" | "had"
            | "been" | "being" | "about" | "into" | "over" | "under" | "between" | "does"
            | "did" | "can" | "could" | "would" | "should" | "will" | "shall" | "our" | "your"
            | "their" | "his" | "her" | "its" | "they" | "them" | "you" | "not" | "but" | "all"
            | "any" | "some" | "tell" | "show" | "give" | "find" | "know" | "need" | "before"
            | "les" | "des" | "une" | "est" | "sont" | "pour" | "dans" | "chez" | "quel"
            | "quels" | "quelle" | "quelles" | "avec" | "sur" | "par" | "tout" | "que" | "qui"
            | "los" | "las" | "una" | "por" | "para" | "con" | "como" | "der" | "die" | "das"
            | "und" | "mit" | "von" | "ist" | "sind"
    )
}

fn is_cjk_char(c: char) -> bool {
    matches!(
        c as u32,
        0x3040..=0x30FF | 0x3400..=0x4DBF | 0x4E00..=0x9FFF | 0xAC00..=0xD7AF
    )
}

fn bm25_tokens(text: &str) -> Vec<String> {
    let norm = normalize_name(text);
    let mut out: Vec<String> = Vec::new();
    for t in norm.split_whitespace() {
        let char_count = t.chars().count();
        if char_count < 2 || is_bm25_stopword(t) {
            continue;
        }
        out.push(t.to_string());
        // Emit overlapping 2-char bigrams for space-free CJK/Kana/Hangul runs so Japanese/Chinese/Korean
        // Hindsight queries recall names and concepts naturally without space segmentation.
        if char_count >= 3 && t.chars().any(is_cjk_char) {
            let chars: Vec<char> = t.chars().collect();
            for win in chars.windows(2) {
                if win.iter().any(|&c| is_cjk_char(c)) {
                    let bi: String = win.iter().collect();
                    out.push(bi);
                }
            }
        }
    }
    out
}

fn semantic_features(text: &str) -> HashMap<String, f32> {
    let norm = normalize_name(text);
    let mut weights: HashMap<String, f32> = HashMap::new();
    let tokens: Vec<&str> = norm
        .split_whitespace()
        .filter(|t| t.len() >= 2 && !is_bm25_stopword(t))
        .collect();

    for tok in &tokens {
        // Exact token feature (strong weight)
        *weights.entry(format!("w:{}", tok)).or_insert(0.0) += 2.2;
        // Stemmed prefix for inflectional tolerance (objections -> object, pricing -> pricin)
        if tok.len() >= 5 {
            let stem_len = tok.len().min(6);
            if let Some(stem) = tok.get(..stem_len) {
                *weights.entry(format!("s:{}", stem)).or_insert(0.0) += 1.0;
            }
        }
        // Concept tags (multilingual + domain synonym bridge)
        for &concept in concept_tags_for_token(tok) {
            *weights.entry(concept.to_string()).or_insert(0.0) += 2.6;
        }
        // Character 3-grams for typo tolerance ("globlebank" <-> "globalbank")
        let chars: Vec<char> = tok.chars().collect();
        if chars.len() >= 4 {
            let mut padded = Vec::with_capacity(chars.len() + 2);
            padded.push('^');
            padded.extend_from_slice(&chars);
            padded.push('$');
            for win in padded.windows(3) {
                let tri: String = win.iter().collect();
                *weights.entry(format!("g:{}", tri)).or_insert(0.0) += 0.65;
            }
        }
    }
    weights
}

// ── Native Temporal Constraint Parser (inspired by Hindsight temporal_extraction.py) ──────────

fn days_from_ymd(y: i32, m: u32, d: u32) -> i32 {
    let y_adj = if m <= 2 { y - 1 } else { y };
    let era = if y_adj >= 0 { y_adj } else { y_adj - 399 } / 400;
    let yoe = (y_adj - era * 400) as u32;
    let mp = if m > 2 { m - 3 } else { m + 9 };
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + (doe as i32) - 719468
}

pub fn parse_iso_date(raw: &str) -> Option<i32> {
    let s = raw.trim();
    let bytes = s.as_bytes();
    if bytes.len() < 10 || !bytes[0..10].iter().all(|b| b.is_ascii()) {
        return None;
    }
    if bytes[4] != b'-' || bytes[7] != b'-' {
        return None;
    }
    let y: i32 = s[0..4].parse().ok()?;
    let m: u32 = s[5..7].parse().ok()?;
    let d: u32 = s[8..10].parse().ok()?;
    if !(1970..=2100).contains(&y) || !(1..=12).contains(&m) || d == 0 || d > month_days(y, m) {
        return None;
    }
    Some(days_from_ymd(y, m, d))
}

fn ymd_from_days(z: i32) -> (i32, u32, u32) {
    let z = z + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u32;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = (yoe as i32) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    (year, m, d)
}

fn month_days(year: i32, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0) {
                29
            } else {
                28
            }
        }
        _ => 30,
    }
}

fn parse_month_name(tok: &str) -> Option<u32> {
    match tok {
        "jan" | "january" | "janvier" | "enero" | "janeiro" | "januar" => Some(1),
        "feb" | "february" | "fevrier" | "febrero" | "fevereiro" | "februar" => Some(2),
        "mar" | "march" | "mars" | "marzo" | "marco" | "marz" => Some(3),
        "apr" | "april" | "avril" | "abril" => Some(4),
        "may" | "mai" | "mayo" | "maio" => Some(5),
        "jun" | "june" | "juin" | "junio" | "junho" | "juni" => Some(6),
        "jul" | "july" | "juillet" | "julio" | "julho" | "juli" => Some(7),
        "aug" | "august" | "aout" | "agosto" => Some(8),
        "sep" | "sept" | "september" | "septembre" | "septiembre" | "setembro" => Some(9),
        "oct" | "october" | "octobre" | "octubre" | "outubro" | "oktober" => Some(10),
        "nov" | "november" | "novembre" | "noviembre" | "novembro" => Some(11),
        "dec" | "december" | "decembre" | "diciembre" | "dezembro" | "dezember" => Some(12),
        _ => None,
    }
}

pub fn extract_temporal_constraint(query: &str, reference_date: Option<&str>) -> Option<TemporalConstraint> {
    let ref_day = reference_date
        .and_then(parse_iso_date)
        .unwrap_or_else(|| days_from_ymd(2026, 12, 1));
    let (ref_year, ref_month, _ref_dom) = ymd_from_days(ref_day);

    // 1. Check explicit ISO date YYYY-MM-DD in raw query
    for raw_tok in query.split(|c: char| !c.is_ascii_alphanumeric() && c != '-') {
        if raw_tok.len() == 10 {
            if let Some(day) = parse_iso_date(raw_tok) {
                return Some(TemporalConstraint {
                    start_day: day - 3,
                    end_day: day + 3,
                    label: format!("around {}", raw_tok),
                });
            }
        } else if raw_tok.len() == 7 && raw_tok.is_ascii() && raw_tok.as_bytes()[4] == b'-' {
            if let (Ok(y), Ok(m)) = (raw_tok[0..4].parse::<i32>(), raw_tok[5..7].parse::<u32>()) {
                if (1..=12).contains(&m) {
                    let start = days_from_ymd(y, m, 1);
                    let end = days_from_ymd(y, m, month_days(y, m));
                    return Some(TemporalConstraint {
                        start_day: start,
                        end_day: end,
                        label: raw_tok.to_string(),
                    });
                }
            }
        }
    }

    let norm = normalize_name(query);
    let toks: Vec<&str> = norm.split_whitespace().collect();

    // Find explicit 4-digit year if present
    let explicit_year: Option<i32> = toks.iter().find_map(|t| {
        if t.len() == 4 {
            t.parse::<i32>().ok().filter(|&y| (2018..=2035).contains(&y))
        } else {
            None
        }
    });
    let target_year = explicit_year.unwrap_or(ref_year);

    // 2. Quarters: Q1, Q2, Q3, Q4 (but ignore "from Q3 to Q4" causal phrasing if both Q3 & Q4 appear, use combined span!)
    let mut quarters: Vec<u32> = Vec::new();
    for tok in &toks {
        match *tok {
            "q1" => quarters.push(1),
            "q2" => quarters.push(2),
            "q3" => quarters.push(3),
            "q4" => quarters.push(4),
            _ => {}
        }
    }
    if !quarters.is_empty() {
        let min_q = *quarters.iter().min().unwrap();
        let max_q = *quarters.iter().max().unwrap();
        let start_m = (min_q - 1) * 3 + 1;
        let end_m = max_q * 3;
        let start = days_from_ymd(target_year, start_m, 1);
        let end = days_from_ymd(target_year, end_m, month_days(target_year, end_m));
        let label = if min_q == max_q {
            format!("Q{} {}", min_q, target_year)
        } else {
            format!("Q{}-Q{} {}", min_q, max_q, target_year)
        };
        return Some(TemporalConstraint {
            start_day: start,
            end_day: end,
            label,
        });
    }

    // 3. Named months (English, French, Spanish, Portuguese, German)
    for (i, tok) in toks.iter().enumerate() {
        if let Some(m) = parse_month_name(tok) {
            let start = days_from_ymd(target_year, m, 1);
            let is_since = i > 0 && matches!(toks[i - 1], "since" | "depuis" | "desde" | "seit");
            let end = if is_since {
                ref_day
            } else {
                days_from_ymd(target_year, m, month_days(target_year, m))
            };
            return Some(TemporalConstraint {
                start_day: start,
                end_day: end,
                label: if is_since {
                    format!("since {:04}-{:02}", target_year, m)
                } else {
                    format!("{:04}-{:02}", target_year, m)
                },
            });
        }
    }

    // 4. Relative phrases
    if norm.contains("last month") || norm.contains("mois dernier") {
        let (y, m) = if ref_month == 1 {
            (ref_year - 1, 12)
        } else {
            (ref_year, ref_month - 1)
        };
        return Some(TemporalConstraint {
            start_day: days_from_ymd(y, m, 1),
            end_day: days_from_ymd(y, m, month_days(y, m)),
            label: format!("last month ({:04}-{:02})", y, m),
        });
    }
    if norm.contains("this month") || norm.contains("ce mois") {
        return Some(TemporalConstraint {
            start_day: days_from_ymd(ref_year, ref_month, 1),
            end_day: days_from_ymd(ref_year, ref_month, month_days(ref_year, ref_month)),
            label: format!("this month ({:04}-{:02})", ref_year, ref_month),
        });
    }
    if norm.contains("last week") || norm.contains("semaine derniere") {
        return Some(TemporalConstraint {
            start_day: ref_day - 14,
            end_day: ref_day - 1,
            label: "last week".to_string(),
        });
    }
    if norm.contains("this week") || norm.contains("cette semaine") || norm.contains("past 7 days") {
        return Some(TemporalConstraint {
            start_day: ref_day - 7,
            end_day: ref_day,
            label: "this week".to_string(),
        });
    }
    if norm.contains("past 30 days") || norm.contains("last 30 days") || norm.contains("recently") || norm.contains("recemment") {
        return Some(TemporalConstraint {
            start_day: ref_day - 30,
            end_day: ref_day,
            label: "last 30 days".to_string(),
        });
    }
    if norm.contains("yesterday") || norm.contains("hier") {
        return Some(TemporalConstraint {
            start_day: ref_day - 1,
            end_day: ref_day,
            label: "yesterday".to_string(),
        });
    }
    if norm.contains("today") || norm.contains("aujourd hui") {
        return Some(TemporalConstraint {
            start_day: ref_day,
            end_day: ref_day,
            label: "today".to_string(),
        });
    }
    if let Some(y) = explicit_year {
        return Some(TemporalConstraint {
            start_day: days_from_ymd(y, 1, 1),
            end_day: days_from_ymd(y, 12, 31),
            label: format!("year {}", y),
        });
    }
    None
}

// ── Build Hindsight Memory Bank from Compiled Ontology + Raw Readings ─────────────────────────

fn is_experience_attr(attr: &str) -> bool {
    matches!(
        attr,
        "commitment"
            | "commitments"
            | "risk"
            | "risks"
            | "loss_reason"
            | "loss_reasons"
            | "win_reason"
            | "win_reasons"
            | "objection"
            | "decision"
            | "blocker"
            | "action"
            | "coaching"
    )
}

pub fn build_hindsight_bank(
    compiled: &CompiledOntology,
    raw_readings: &[AttributeReading],
) -> HindsightBank {
    let t0 = Instant::now();
    let mut units: Vec<MemoryUnit> = Vec::with_capacity(
        compiled.nodes.len() * 2 + compiled.edges.len() + raw_readings.len() + compiled.semantic_edges.len(),
    );
    let mut causal_links: Vec<CausalLink> = Vec::new();
    let mut node_by_id: HashMap<&str, usize> = HashMap::new();
    for (idx, n) in compiled.nodes.iter().enumerate() {
        node_by_id.insert(n.id.as_str(), idx);
    }

    let resolve_canon = |raw_id: &str| -> String {
        compiled
            .alias_to_canonical
            .get(raw_id)
            .cloned()
            .unwrap_or_else(|| raw_id.to_string())
    };

    // 1. World & Experience units from Entity Nodes (meetings become Experience, others World)
    for node in &compiled.nodes {
        let desc = scrub_secrets(node.description.trim());
        let alias_str = if node.aliases.is_empty() {
            String::new()
        } else {
            format!(" (aliases: {})", node.aliases.join(", "))
        };
        let date_str = node.occurred_on.clone().unwrap_or_default();
        let text = if desc.is_empty() {
            format!("{} [{}]{}", node.label, node.kind, alias_str)
        } else {
            format!("{} [{}]{}: {}", node.label, node.kind, alias_str, desc)
        };
        let network = if node.kind == "meeting" {
            MemoryNetwork::Experience
        } else {
            MemoryNetwork::World
        };
        units.push(MemoryUnit {
            id: format!("u:node:{}", node.id),
            network,
            subject_id: node.id.clone(),
            subject_label: node.label.clone(),
            subject_kind: node.kind.clone(),
            attribute_key: if node.kind == "meeting" {
                "meeting_summary".into()
            } else {
                "profile".into()
            },
            text,
            occurred_day: parse_iso_date(&date_str),
            date_str,
            proof_count: node.meetings.len().max(1),
            certified: node.certified,
            source_files: node.meetings.clone(),
            entity_ids: vec![node.id.clone()],
        });
    }

    // 2. World units from Audited Knowledge Edges (entity relationships)
    for (eidx, edge) in compiled.edges.iter().enumerate() {
        let from_label = node_by_id
            .get(edge.from.as_str())
            .map(|&i| compiled.nodes[i].label.clone())
            .unwrap_or_else(|| edge.from.clone());
        let to_label = node_by_id
            .get(edge.to.as_str())
            .map(|&i| compiled.nodes[i].label.clone())
            .unwrap_or_else(|| edge.to.clone());
        let reason = scrub_secrets(edge.reason.trim());
        let text = if reason.is_empty() {
            format!("{} -> {} -> {}", from_label, edge.kind, to_label)
        } else {
            format!("{} -> {} -> {} ({})", from_label, edge.kind, to_label, reason)
        };
        let date_str = edge
            .meetings
            .iter()
            .find_map(|m| m.get(0..10).filter(|s| parse_iso_date(s).is_some()))
            .unwrap_or("")
            .to_string();
        units.push(MemoryUnit {
            id: format!("u:edge:{}", eidx),
            network: MemoryNetwork::World,
            subject_id: edge.from.clone(),
            subject_label: from_label,
            subject_kind: "relation".into(),
            attribute_key: edge.kind.clone(),
            text,
            occurred_day: parse_iso_date(&date_str),
            date_str,
            proof_count: edge.weight.max(1),
            certified: edge.confidence == "EXTRACTED",
            source_files: edge.meetings.clone(),
            entity_ids: vec![edge.from.clone(), edge.to.clone()],
        });
    }

    // 3. World + Experience units from ALL Attribute Readings (including single-reading commitments, risks, wins!)
    let mut grouped_readings: BTreeMap<(String, String), Vec<&AttributeReading>> = BTreeMap::new();
    let mut unit_indices_by_subject_attr: HashMap<(String, String), Vec<usize>> = HashMap::new();

    for (ridx, r) in raw_readings.iter().enumerate() {
        let canon_sub = resolve_canon(&r.subject_id);
        let sub_label = node_by_id
            .get(canon_sub.as_str())
            .map(|&i| compiled.nodes[i].label.clone())
            .unwrap_or_else(|| r.subject_label.clone());
        let sub_kind = node_by_id
            .get(canon_sub.as_str())
            .map(|&i| compiled.nodes[i].kind.clone())
            .unwrap_or_else(|| "entity".into());
        let clean_val = scrub_secrets(r.value.trim());
        let clean_quote = scrub_secrets(r.quote.trim());
        let text = if clean_quote.is_empty() {
            format!("{} [{}]: {} ({})", sub_label, r.attribute_key, clean_val, r.date)
        } else {
            format!(
                "{} [{}]: {} ({}) [quote: \"{}\"]",
                sub_label, r.attribute_key, clean_val, r.date, clean_quote
            )
        };
        let network = if is_experience_attr(&r.attribute_key) {
            MemoryNetwork::Experience
        } else {
            MemoryNetwork::World
        };
        let uidx = units.len();
        units.push(MemoryUnit {
            id: format!("u:read:{}", if r.id.is_empty() { ridx.to_string() } else { r.id.clone() }),
            network,
            subject_id: canon_sub.clone(),
            subject_label: sub_label,
            subject_kind: sub_kind,
            attribute_key: r.attribute_key.clone(),
            text,
            occurred_day: parse_iso_date(&r.date),
            date_str: r.date.clone(),
            proof_count: 1,
            certified: r.certified,
            source_files: if r.source_file.is_empty() {
                vec![]
            } else {
                vec![r.source_file.clone()]
            },
            entity_ids: vec![canon_sub.clone()],
        });
        grouped_readings
            .entry((canon_sub.clone(), r.attribute_key.clone()))
            .or_default()
            .push(r);
        unit_indices_by_subject_attr
            .entry((canon_sub, r.attribute_key.clone()))
            .or_default()
            .push(uidx);
    }

    // 4. Consolidated Observations (Hindsight observation model: proof_count + temporal span + bracketed revision history)
    for ((canon_sub, attr_key), mut group) in grouped_readings {
        if group.is_empty() {
            continue;
        }
        group.sort_by(|a, b| {
            let da = parse_iso_date(&a.date).unwrap_or(0);
            let db = parse_iso_date(&b.date).unwrap_or(0);
            da.cmp(&db).then_with(|| a.order_index.cmp(&b.order_index))
        });

        let sub_label = node_by_id
            .get(canon_sub.as_str())
            .map(|&i| compiled.nodes[i].label.clone())
            .unwrap_or_else(|| group[0].subject_label.clone());
        let sub_kind = node_by_id
            .get(canon_sub.as_str())
            .map(|&i| compiled.nodes[i].kind.clone())
            .unwrap_or_else(|| "entity".into());

        // Check same-day contradiction vs chronological evolution vs multi-item experience (like risks/commitments)
        let latest = group[group.len() - 1];
        let latest_date = latest.date.clone();
        let same_day_latest: Vec<&&AttributeReading> = group
            .iter()
            .filter(|r| r.date == latest_date)
            .collect();
        let mut distinct_latest_vals: Vec<String> = Vec::new();
        for r in &same_day_latest {
            let v = scrub_secrets(r.value.trim());
            if !distinct_latest_vals.iter().any(|x| x.eq_ignore_ascii_case(&v)) {
                distinct_latest_vals.push(v);
            }
        }

        let mut sources: BTreeSet<String> = BTreeSet::new();
        for r in &group {
            if !r.source_file.is_empty() {
                sources.insert(r.source_file.clone());
            }
        }

        let obs_text = if distinct_latest_vals.len() > 1 && !is_experience_attr(&attr_key) {
            // Contradiction observation!
            format!(
                "CONFLICT on {} [{}] ({}): {} vs {} (do not silently pick one; {} proofs)",
                sub_label,
                attr_key,
                latest_date,
                distinct_latest_vals[0],
                distinct_latest_vals[1],
                group.len()
            )
        } else if group.len() > 1 && !is_experience_attr(&attr_key) {
            // Hindsight bracketed state-evolution observation: current value (date: prior value)
            let mut history_parts: Vec<String> = Vec::new();
            let curr_val = scrub_secrets(latest.value.trim());
            for prev in &group[..group.len() - 1] {
                let pv = scrub_secrets(prev.value.trim());
                if !pv.eq_ignore_ascii_case(&curr_val) {
                    history_parts.push(format!("{}: {}", prev.date, pv));
                }
            }
            if history_parts.is_empty() {
                format!(
                    "{} [{}] is {} (confirmed across {} meetings, latest {})",
                    sub_label,
                    attr_key,
                    curr_val,
                    group.len(),
                    latest_date
                )
            } else {
                format!(
                    "{} [{}] is now {} as of {} (previously: {}; {} proofs)",
                    sub_label,
                    attr_key,
                    curr_val,
                    latest_date,
                    history_parts.join("; "),
                    group.len()
                )
            }
        } else if is_experience_attr(&attr_key) {
            let bullets: Vec<String> = group
                .iter()
                .map(|r| format!("{} ({})", scrub_secrets(r.value.trim()), r.date))
                .collect();
            format!(
                "{} {} summary ({} item{}): {}",
                sub_label,
                attr_key,
                group.len(),
                if group.len() == 1 { "" } else { "s" },
                bullets.join("; ")
            )
        } else {
            continue;
        };

        units.push(MemoryUnit {
            id: format!("u:obs:{}:{}", canon_sub, attr_key),
            network: MemoryNetwork::Observation,
            subject_id: canon_sub.clone(),
            subject_label: sub_label,
            subject_kind: sub_kind,
            attribute_key: attr_key,
            text: obs_text,
            occurred_day: parse_iso_date(&latest_date),
            date_str: latest_date,
            proof_count: group.len(),
            certified: group.iter().any(|r| r.certified),
            source_files: sources.into_iter().collect(),
            entity_ids: vec![canon_sub],
        });
    }

    // 5. Pre-Compiled Standing Mental Models (one O(1) brief per person / account / deal)
    let mut mental_model_by_entity: HashMap<String, u32> = HashMap::new();
    let mut edges_by_node: HashMap<&str, Vec<usize>> = HashMap::new();
    for (eidx, e) in compiled.edges.iter().enumerate() {
        edges_by_node.entry(e.from.as_str()).or_default().push(eidx);
        edges_by_node.entry(e.to.as_str()).or_default().push(eidx);
    }
    let mut readings_by_sub: HashMap<String, Vec<&AttributeReading>> = HashMap::new();
    for r in raw_readings {
        readings_by_sub
            .entry(resolve_canon(&r.subject_id))
            .or_default()
            .push(r);
    }

    for node in &compiled.nodes {
        if !matches!(node.kind.as_str(), "person" | "account" | "deal") {
            continue;
        }
        let mut parts: Vec<String> = Vec::new();
        let desc = scrub_secrets(node.description.trim());
        if !desc.is_empty() {
            parts.push(desc);
        }

        // Gather connected entities (1-hop neighbors) and collect their entity_ids for graph reach
        let mut connected_ids: BTreeSet<String> = BTreeSet::new();
        connected_ids.insert(node.id.clone());
        let mut rel_summaries: Vec<String> = Vec::new();
        if let Some(eidxs) = edges_by_node.get(node.id.as_str()) {
            for &eidx in eidxs.iter().take(5) {
                let e = &compiled.edges[eidx];
                let other_id = if e.from == node.id { &e.to } else { &e.from };
                connected_ids.insert(other_id.clone());
                let other_label = node_by_id
                    .get(other_id.as_str())
                    .map(|&i| compiled.nodes[i].label.as_str())
                    .unwrap_or(other_id.as_str());
                let reason = scrub_secrets(e.reason.trim());
                if reason.is_empty() {
                    rel_summaries.push(format!("{} {}", e.kind, other_label));
                } else {
                    rel_summaries.push(format!("{} {} ({})", e.kind, other_label, reason));
                }
            }
        }
        if !rel_summaries.is_empty() {
            parts.push(format!("Links: {}", rel_summaries.join("; ")));
        }

        // Latest readings for this subject (amount, close_date, risk, commitment, win_reason)
        let mut latest_day: Option<i32> = None;
        let mut latest_date_str = String::new();
        let mut sources: BTreeSet<String> = node.meetings.iter().cloned().collect();
        let mut proof_count = node.meetings.len().max(1);

        if let Some(rs) = readings_by_sub.get(&node.id) {
            proof_count += rs.len();
            let mut sorted_rs = rs.clone();
            sorted_rs.sort_by(|a, b| {
                let da = parse_iso_date(&a.date).unwrap_or(0);
                let db = parse_iso_date(&b.date).unwrap_or(0);
                db.cmp(&da).then_with(|| b.order_index.cmp(&a.order_index))
            });
            let mut key_facts: Vec<String> = Vec::new();
            let mut seen_keys: HashSet<String> = HashSet::new();
            for r in &sorted_rs {
                if let Some(d) = parse_iso_date(&r.date) {
                    if latest_day.map_or(true, |cur| d > cur) {
                        latest_day = Some(d);
                        latest_date_str = r.date.clone();
                    }
                }
                if !r.source_file.is_empty() {
                    sources.insert(r.source_file.clone());
                }
                // Keep all risks/commitments, and latest of each scalar attribute
                if is_experience_attr(&r.attribute_key) || seen_keys.insert(r.attribute_key.clone()) {
                    if key_facts.len() < 5 {
                        key_facts.push(format!(
                            "{}={} ({})",
                            r.attribute_key,
                            scrub_secrets(r.value.trim()),
                            r.date
                        ));
                    }
                }
            }
            if !key_facts.is_empty() {
                parts.push(format!("Key state: {}", key_facts.join(" | ")));
            }
        }

        let model_text = format!(
            "Mental Model [{} | {}]: {}",
            node.label,
            node.kind,
            parts.join(" · ")
        );
        let uidx = units.len() as u32;
        mental_model_by_entity.insert(node.id.clone(), uidx);
        units.push(MemoryUnit {
            id: format!("u:mm:{}", node.id),
            network: MemoryNetwork::MentalModel,
            subject_id: node.id.clone(),
            subject_label: node.label.clone(),
            subject_kind: node.kind.clone(),
            attribute_key: "mental_model".into(),
            text: model_text,
            occurred_day: latest_day,
            date_str: latest_date_str,
            proof_count,
            certified: node.certified,
            source_files: sources.into_iter().take(6).collect(),
            entity_ids: connected_ids.into_iter().collect(),
        });
    }

    // 6. Build Typed Graph Adjacency (Entity + Temporal + Causal links)
    let n_units = units.len();
    let mut adjacency: Vec<Vec<(u32, f32, LinkKind)>> = vec![Vec::new(); n_units];
    let mut entity_to_units: HashMap<String, Vec<u32>> = HashMap::new();

    for (idx, u) in units.iter().enumerate() {
        for eid in &u.entity_ids {
            entity_to_units.entry(eid.clone()).or_default().push(idx as u32);
        }
    }

    // 6a. Entity co-occurrence links (capped per entity to prevent O(N^2) blowups on hub entities)
    for uids in entity_to_units.values() {
        let cap = uids.len().min(MAX_ENTITY_GROUP_LINK_FANOUT);
        for i in 0..cap {
            let a = uids[i] as usize;
            for j in (i + 1)..cap {
                let b = uids[j] as usize;
                let w = if units[a].network == MemoryNetwork::MentalModel
                    || units[b].network == MemoryNetwork::MentalModel
                {
                    0.85
                } else {
                    0.70
                };
                adjacency[a].push((b as u32, w, LinkKind::Entity));
                adjacency[b].push((a as u32, w, LinkKind::Entity));
            }
        }
    }

    // 6b. Temporal chain links per subject (adjacent chronological units on same subject)
    let mut by_subject: HashMap<&str, Vec<(i32, u32)>> = HashMap::new();
    for (idx, u) in units.iter().enumerate() {
        if let Some(day) = u.occurred_day {
            by_subject
                .entry(u.subject_id.as_str())
                .or_default()
                .push((day, idx as u32));
        }
    }
    for mut seq in by_subject.into_values() {
        if seq.len() < 2 {
            continue;
        }
        seq.sort_unstable();
        for pair in seq.windows(2) {
            let (d1, u1) = pair[0];
            let (d2, u2) = pair[1];
            let delta = (d2 - d1).unsigned_abs() as f32;
            let decay = 1.0 / (1.0 + delta / 30.0);
            let w = (0.45 + 0.45 * decay).min(0.9);
            adjacency[u1 as usize].push((u2, w, LinkKind::Temporal));
            adjacency[u2 as usize].push((u1, w, LinkKind::Temporal));
        }
    }

    // 6c. Deterministic Causal Links (Hindsight causal_links.py: risk -> slip/close_date, commitment -> risk, win_reason -> renewal)
    let mut subjects_set: BTreeSet<String> = BTreeSet::new();
    for (sub, _) in unit_indices_by_subject_attr.keys() {
        subjects_set.insert(sub.clone());
    }
    for sub in &subjects_set {
        let risks = unit_indices_by_subject_attr
            .get(&(sub.clone(), "risk".into()))
            .cloned()
            .unwrap_or_default();
        let closes = unit_indices_by_subject_attr
            .get(&(sub.clone(), "close_date".into()))
            .cloned()
            .unwrap_or_default();
        let wins = unit_indices_by_subject_attr
            .get(&(sub.clone(), "win_reason".into()))
            .cloned()
            .unwrap_or_default();
        let amounts = unit_indices_by_subject_attr
            .get(&(sub.clone(), "amount".into()))
            .cloned()
            .unwrap_or_default();

        // Risk -> Close date slip (caused_by)
        for &ru in &risks {
            for &cu in &closes {
                if ru != cu {
                    adjacency[ru].push((cu as u32, 0.95, LinkKind::Causal));
                    adjacency[cu].push((ru as u32, 0.95, LinkKind::Causal));
                    if causal_links.len() < 64 {
                        causal_links.push(CausalLink {
                            from_unit: cu,
                            to_unit: ru,
                            relation: "caused_by",
                            description: format!(
                                "{} schedule shift ({}) caused_by {}",
                                units[cu].subject_label, units[cu].date_str, units[ru].text
                            ),
                        });
                    }
                }
            }
            for &au in &amounts {
                if ru != au {
                    adjacency[ru].push((au as u32, 0.75, LinkKind::Causal));
                    adjacency[au].push((ru as u32, 0.75, LinkKind::Causal));
                }
            }
        }
        // Win reason -> Account/Deal Mental Model (enables)
        if let Some(&mm_idx) = mental_model_by_entity.get(sub) {
            for &wu in &wins {
                adjacency[wu].push((mm_idx, 0.92, LinkKind::Causal));
                adjacency[mm_idx as usize].push((wu as u32, 0.92, LinkKind::Causal));
                if causal_links.len() < 64 {
                    causal_links.push(CausalLink {
                        from_unit: wu,
                        to_unit: mm_idx as usize,
                        relation: "enables",
                        description: format!("{} enables {}", units[wu].text, units[mm_idx as usize].subject_label),
                    });
                }
            }
        }
    }

    // Cross-entity causal links: a person's commitment or blocking edge linked to a deal's risk!
    let mut commitment_units: Vec<usize> = Vec::new();
    let mut risk_units: Vec<usize> = Vec::new();
    for (idx, u) in units.iter().enumerate() {
        if u.attribute_key == "commitment" {
            commitment_units.push(idx);
        } else if u.attribute_key == "risk" || u.attribute_key.contains("block") {
            risk_units.push(idx);
        }
    }
    for &cu in &commitment_units {
        let c_toks: HashSet<String> = bm25_tokens(&units[cu].text).into_iter().collect();
        for &ru in &risk_units {
            if cu == ru {
                continue;
            }
            let r_toks = bm25_tokens(&units[ru].text);
            let shared = r_toks.iter().filter(|t| c_toks.contains(*t)).count();
            if shared >= 2 {
                adjacency[cu].push((ru as u32, 0.92, LinkKind::Causal));
                adjacency[ru].push((cu as u32, 0.92, LinkKind::Causal));
                if causal_links.len() < 64 {
                    causal_links.push(CausalLink {
                        from_unit: cu,
                        to_unit: ru,
                        relation: "mitigates",
                        description: format!("{} mitigates {}", units[cu].text, units[ru].text),
                    });
                }
            }
        }
    }

    // 6d. Pre-index entity labels & aliases for O(query_tokens) lookup instead of O(N) scan
    let mut entity_label_index: HashMap<String, Vec<usize>> = HashMap::new();
    let mut entity_norm_labels: Vec<(String, String, Vec<String>)> =
        Vec::with_capacity(compiled.nodes.len());
    for (nidx, node) in compiled.nodes.iter().enumerate() {
        let norm_label = normalize_name(&node.label);
        let norm_aliases: Vec<String> = node
            .aliases
            .iter()
            .map(|a| normalize_name(a))
            .filter(|a| a.len() >= 3)
            .collect();
        let mut seen_toks: HashSet<&str> = HashSet::new();
        for tok in norm_label.split_whitespace() {
            if tok.len() >= 3 && !is_bm25_stopword(tok) && seen_toks.insert(tok) {
                entity_label_index.entry(tok.to_string()).or_default().push(nidx);
            }
        }
        for al in &norm_aliases {
            for tok in al.split_whitespace() {
                if tok.len() >= 3 && !is_bm25_stopword(tok) && seen_toks.insert(tok) {
                    entity_label_index.entry(tok.to_string()).or_default().push(nidx);
                }
            }
        }
        entity_norm_labels.push((node.id.clone(), norm_label, norm_aliases));
    }

    // 7. Build Pre-Computed BM25 Inverted Index, Sparse Semantic Index, & Sorted Temporal Index
    let mut bm25_postings: HashMap<String, Vec<(u32, u16)>> = HashMap::new();
    let mut doc_lens: Vec<u16> = Vec::with_capacity(n_units);
    let mut total_len: usize = 0;

    let mut semantic_postings: HashMap<String, Vec<(u32, f32)>> = HashMap::new();
    let mut doc_sem_norms: Vec<f32> = Vec::with_capacity(n_units);

    let mut temporal_index: Vec<(i32, u32)> = Vec::new();

    for (idx, u) in units.iter().enumerate() {
        let uid = idx as u32;

        // BM25
        let toks = bm25_tokens(&u.text);
        let dlen = toks.len().min(u16::MAX as usize) as u16;
        doc_lens.push(dlen);
        total_len += dlen as usize;
        let mut tf_map: HashMap<String, u16> = HashMap::new();
        for t in toks {
            let entry = tf_map.entry(t).or_insert(0);
            *entry = entry.saturating_add(1);
        }
        for (tok, tf) in tf_map {
            bm25_postings.entry(tok).or_default().push((uid, tf));
        }

        // Sparse Semantic (trigrams + stems + multilingual concepts)
        let feats = semantic_features(&u.text);
        let mut norm_sq: f32 = 0.0;
        for (feat, w) in feats {
            norm_sq += w * w;
            semantic_postings.entry(feat).or_default().push((uid, w));
        }
        doc_sem_norms.push(norm_sq.sqrt().max(1e-6));

        // Temporal sorted index
        if let Some(day) = u.occurred_day {
            temporal_index.push((day, uid));
        }
    }

    temporal_index.sort_unstable();
    let avg_doc_len = if n_units > 0 {
        (total_len as f64 / n_units as f64).max(1.0)
    } else {
        1.0
    };

    HindsightBank {
        units,
        bm25_postings,
        doc_lens,
        avg_doc_len,
        semantic_postings,
        doc_sem_norms,
        adjacency,
        entity_to_units,
        mental_model_by_entity,
        entity_label_index,
        entity_norm_labels,
        temporal_index,
        causal_links,
        build_ms: (t0.elapsed().as_secs_f64() * 1000.0 * 100.0).round() / 100.0,
    }
}

// ── Incremental Runtime Retain (`hindsight_retain`) ───────────────────────────────────────────

pub fn retain_memory_unit(
    bank: &mut HindsightBank,
    network: MemoryNetwork,
    subject_id: String,
    subject_label: String,
    attribute_key: String,
    text: String,
    date_str: String,
    source_file: String,
) -> usize {
    let uid = bank.units.len() as u32;
    let clean_text = scrub_secrets(text.trim());
    let occurred_day = parse_iso_date(&date_str);
    let unit = MemoryUnit {
        id: format!("u:retained:{}", uid),
        network,
        subject_id: subject_id.clone(),
        subject_label,
        subject_kind: "retained".into(),
        attribute_key,
        text: clean_text.clone(),
        date_str,
        occurred_day,
        proof_count: 1,
        certified: true,
        source_files: if source_file.is_empty() {
            vec![]
        } else {
            vec![source_file]
        },
        entity_ids: vec![subject_id.clone()],
    };

    // Index BM25
    let toks = bm25_tokens(&clean_text);
    let dlen = toks.len().min(u16::MAX as usize) as u16;
    bank.doc_lens.push(dlen);
    let n_f = bank.doc_lens.len() as f64;
    bank.avg_doc_len = ((bank.avg_doc_len * (n_f - 1.0)) + dlen as f64) / n_f.max(1.0);
    let mut tf_map: HashMap<String, u16> = HashMap::new();
    for t in toks {
        let e = tf_map.entry(t).or_insert(0);
        *e = e.saturating_add(1);
    }
    for (tok, tf) in tf_map {
        bank.bm25_postings.entry(tok).or_default().push((uid, tf));
    }

    // Index Semantic
    let feats = semantic_features(&clean_text);
    let mut norm_sq: f32 = 0.0;
    for (feat, w) in feats {
        norm_sq += w * w;
        bank.semantic_postings.entry(feat).or_default().push((uid, w));
    }
    bank.doc_sem_norms.push(norm_sq.sqrt().max(1e-6));

    // Index Temporal
    if let Some(day) = occurred_day {
        let pos = bank.temporal_index.partition_point(|&(d, _)| d < day);
        bank.temporal_index.insert(pos, (day, uid));
    }

    // Link into Entity Adjacency
    bank.adjacency.push(Vec::new());
    let existing = bank.entity_to_units.entry(subject_id).or_default();
    for &peer in existing.iter().rev().take(8) {
        bank.adjacency[uid as usize].push((peer, 0.80, LinkKind::Entity));
        bank.adjacency[peer as usize].push((uid, 0.80, LinkKind::Entity));
    }
    existing.push(uid);

    bank.units.push(unit);
    uid as usize
}

// ── 4-Way Parallel Recall + Hindsight RRF + Rank-Space Strategy Boosting ──────────────────────

pub fn recall_hindsight(
    bank: &HindsightBank,
    compiled: &CompiledOntology,
    query: &str,
    max_results: usize,
    reference_date: Option<&str>,
) -> HindsightRecallResult {
    let t0 = Instant::now();
    let n_docs = bank.units.len();
    if n_docs == 0 || query.trim().is_empty() {
        return HindsightRecallResult {
            items: vec![],
            mental_models: vec![],
            observations: vec![],
            causal_chains: vec![],
            join_paths: vec![],
            temporal_window: None,
            strategy_boosts: vec![],
            context_block: String::new(),
            recall_ms: 0.0,
            total_units: n_docs,
        };
    }

    let limit = max_results.clamp(1, 24);
    let temporal_constraint = extract_temporal_constraint(query, reference_date);
    let q_norm = normalize_name(query);
    let q_bm25_raw = bm25_tokens(query);
    let q_sem_feats = semantic_features(query);

    let has_causal_intent = q_sem_feats.contains_key("_c_causal")
        || q_sem_feats.contains_key("_c_risk");
    let has_brief_intent = q_sem_feats.contains_key("_c_brief");

    // ── Arm 1: IDF-Selective Okapi BM25 Inverted Index (Hindsight bm25_term_selection.py) ──
    let mut selective_terms: Vec<(f64, String)> = Vec::new();
    let n_f = n_docs as f64;
    let mut seen_q: HashSet<&str> = HashSet::new();
    for tok in &q_bm25_raw {
        if !seen_q.insert(tok.as_str()) {
            continue;
        }
        let df = bank
            .bm25_postings
            .get(tok)
            .map(|p| p.len())
            .unwrap_or(0);
        if df == 0 {
            continue;
        }
        let ratio = df as f64 / n_f;
        // Drop ultra-common terms (>85% corpus) unless query would go empty
        selective_terms.push((ratio, tok.clone()));
    }
    selective_terms.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    let mut chosen_terms: Vec<&str> = selective_terms
        .iter()
        .filter(|(r, _)| *r <= MAX_BM25_DOC_FREQ_RATIO)
        .take(MAX_BM25_TERMS)
        .map(|(_, t)| t.as_str())
        .collect();
    if chosen_terms.is_empty() && !selective_terms.is_empty() {
        chosen_terms.push(selective_terms[0].1.as_str());
    }

    let mut bm25_scores: HashMap<u32, f64> = HashMap::new();
    for term in &chosen_terms {
        if let Some(postings) = bank.bm25_postings.get(*term) {
            let df = postings.len() as f64;
            let idf = ((n_f - df + 0.5) / (df + 0.5) + 1.0).ln();
            for &(uid, tf_u16) in postings {
                let tf = tf_u16 as f64;
                let dl = bank.doc_lens[uid as usize] as f64;
                let denom = tf + BM25_K1 * (1.0 - BM25_B + BM25_B * (dl / bank.avg_doc_len));
                let score = idf * (tf * (BM25_K1 + 1.0)) / denom.max(1e-6);
                *bm25_scores.entry(uid).or_insert(0.0) += score;
            }
        }
    }
    let mut arm_bm25: Vec<(u32, f64)> = bm25_scores.into_iter().collect();
    arm_bm25.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    arm_bm25.truncate(MAX_ARM_CANDIDATES);

    // ── Arm 2: Sparse Semantic Trigram + Multilingual Concept Cosine ──
    let mut q_norm_sq: f32 = 0.0;
    let mut sem_dots: HashMap<u32, f32> = HashMap::new();
    for (feat, qw) in &q_sem_feats {
        q_norm_sq += qw * qw;
        if let Some(postings) = bank.semantic_postings.get(feat) {
            // Skip overly dense trigrams/stems (> 20% of corpus) for blazing-fast O(postings) speed
            if (feat.starts_with("g:") || feat.starts_with("s:")) && postings.len() * 5 > n_docs.max(25) {
                continue;
            }
            for &(uid, dw) in postings {
                *sem_dots.entry(uid).or_insert(0.0) += qw * dw;
            }
        }
    }
    let q_sem_norm = q_norm_sq.sqrt().max(1e-6);
    let mut arm_semantic: Vec<(u32, f64)> = sem_dots
        .into_iter()
        .map(|(uid, dot)| {
            let cos = (dot / (q_sem_norm * bank.doc_sem_norms[uid as usize])) as f64;
            (uid, cos)
        })
        .filter(|(_, s)| *s >= 0.08)
        .collect();
    arm_semantic.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    arm_semantic.truncate(MAX_ARM_CANDIDATES);

    // ── Arm 3: Typed Graph Spreading Activation (Entity + Temporal + Causal 2-hop expansion) ──
    let mut seed_scores: HashMap<u32, f64> = HashMap::new();
    for &(uid, s) in arm_bm25.iter().take(10) {
        *seed_scores.entry(uid).or_insert(0.0) += (s / 8.0).min(1.5);
    }
    for &(uid, s) in arm_semantic.iter().take(10) {
        *seed_scores.entry(uid).or_insert(0.0) += s * 1.4;
    }

    // O(query_tokens) entity lookup via pre-indexed entity_label_index (zero O(N) scan!)
    let mut matched_entity_ids: Vec<String> = Vec::new();
    let q_padded = format!(" {} ", q_norm);
    let mut candidate_nodes: HashSet<usize> = HashSet::new();
    for tok in &q_bm25_raw {
        if let Some(nidxs) = bank.entity_label_index.get(tok) {
            for &nidx in nidxs.iter().take(32) {
                candidate_nodes.insert(nidx);
            }
        }
    }
    for nidx in candidate_nodes {
        let (ref eid, ref label_norm, ref aliases_norm) = bank.entity_norm_labels[nidx];
        let direct_hit = (!label_norm.is_empty() && q_padded.contains(&format!(" {} ", label_norm)))
            || aliases_norm.iter().any(|an| q_padded.contains(&format!(" {} ", an)));
        if direct_hit {
            matched_entity_ids.push(eid.clone());
            if let Some(&mm_uid) = bank.mental_model_by_entity.get(eid) {
                *seed_scores.entry(mm_uid).or_insert(0.0) += if has_brief_intent { 2.5 } else { 1.2 };
            }
            if let Some(uids) = bank.entity_to_units.get(eid) {
                for &uid in uids.iter().take(12) {
                    *seed_scores.entry(uid).or_insert(0.0) += 0.9;
                }
            }
        }
    }

    // 2-hop spreading activation over typed adjacency (causal links get extra lift on causal queries)
    let mut graph_activation: HashMap<u32, f64> = HashMap::new();
    let mut frontier: Vec<(u32, f64)> = seed_scores.iter().map(|(&u, &s)| (u, s)).collect();
    for hop in 0..2 {
        let decay = if hop == 0 { 0.65 } else { 0.35 };
        let mut next_frontier: HashMap<u32, f64> = HashMap::new();
        for (u, act) in frontier {
            if let Some(neighbors) = bank.adjacency.get(u as usize) {
                for &(nb, w, kind) in neighbors {
                    let kind_mult = match kind {
                        LinkKind::Causal => if has_causal_intent { 1.65 } else { 1.20 },
                        LinkKind::Temporal => if temporal_constraint.is_some() { 1.35 } else { 0.95 },
                        LinkKind::Entity => 1.0,
                    };
                    let delta = act * (w as f64) * decay * kind_mult;
                    *graph_activation.entry(nb).or_insert(0.0) += delta;
                    if hop == 0 && delta > 0.15 {
                        *next_frontier.entry(nb).or_insert(0.0) += delta;
                    }
                }
            }
        }
        frontier = next_frontier.into_iter().collect();
    }
    let mut arm_graph: Vec<(u32, f64)> = graph_activation.into_iter().collect();
    arm_graph.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    arm_graph.truncate(MAX_ARM_CANDIDATES);

    // ── Arm 4: Native Temporal Window Arm (O(log N) binary search over sorted epoch days) ──
    let mut arm_temporal: Vec<(u32, f64)> = Vec::new();
    if let Some(ref tc) = temporal_constraint {
        let halo = 14;
        let lo = bank
            .temporal_index
            .partition_point(|&(d, _)| d < tc.start_day - halo);
        let hi = bank
            .temporal_index
            .partition_point(|&(d, _)| d <= tc.end_day + halo);
        let center = (tc.start_day + tc.end_day) as f64 / 2.0;
        let span = ((tc.end_day - tc.start_day).max(1)) as f64;
        for &(day, uid) in &bank.temporal_index[lo..hi] {
            let u = &bank.units[uid as usize];
            let in_window = day >= tc.start_day && day <= tc.end_day;
            let dist = ((day as f64) - center).abs();
            let prox = 1.0 / (1.0 + dist / span);
            // Evidence density & semantic importance: rich experiences (risks, commitments, wins, meetings)
            // and multi-proof observations outrank generic single-line background stubs inside the same date window.
            let is_rich_experience = u.network == MemoryNetwork::Experience
                && matches!(
                    u.attribute_key.as_str(),
                    "meeting_summary" | "risk" | "commitment" | "win_reason" | "loss_reason" | "objection" | "decision"
                );
            let density = (u.proof_count.min(8) as f64) * 0.14
                + (if u.certified { 0.08 } else { 0.0 })
                + if is_rich_experience {
                    0.90
                } else {
                    match u.network {
                        MemoryNetwork::Experience => 0.60,
                        MemoryNetwork::Observation => 0.55,
                        MemoryNetwork::MentalModel => if u.proof_count >= 5 { 0.45 } else { 0.02 },
                        MemoryNetwork::World => 0.02,
                    }
                };
            let score = (if in_window { 1.0 } else { 0.35 }) * (0.40 * prox + density);
            arm_temporal.push((uid, score));
        }
        arm_temporal.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
        arm_temporal.truncate(MAX_ARM_CANDIDATES);
    }

    // ── Hindsight RRF Fusion + Rank-Space Strategy Boosting (fusion.py + recall_boost.py) ──
    // Rank-space boost: 1 / (k + rank / divisor)
    let mut strategy_boosts: Vec<String> = Vec::new();
    let temporal_divisor = if temporal_constraint.is_some() {
        strategy_boosts.push("temporal:high".into());
        8.0
    } else {
        1.0
    };
    let graph_divisor = if has_causal_intent || matched_entity_ids.len() >= 2 {
        strategy_boosts.push("graph:medium".into());
        4.0
    } else {
        1.0
    };
    let semantic_divisor = if arm_bm25.len() < 3 && !arm_semantic.is_empty() {
        strategy_boosts.push("semantic:high".into());
        6.0
    } else {
        1.0
    };

    struct CandidateAcc {
        rrf_raw: f64,
        rrf_boosted: f64,
        arm_count: usize,
        arms: Vec<String>,
        best_sem: f64,
        in_temporal: bool,
    }

    let mut acc_map: HashMap<u32, CandidateAcc> = HashMap::new();
    let mut add_arm = |list: &[(u32, f64)], name: &str, divisor: f64, is_sem: bool, is_temp: bool| {
        for (idx, &(uid, raw_score)) in list.iter().enumerate() {
            let rank = (idx + 1) as f64;
            let base = 1.0 / (RRF_K + rank);
            let boosted = 1.0 / (RRF_K + rank / divisor);
            let entry = acc_map.entry(uid).or_insert_with(|| CandidateAcc {
                rrf_raw: 0.0,
                rrf_boosted: 0.0,
                arm_count: 0,
                arms: Vec::new(),
                best_sem: 0.0,
                in_temporal: false,
            });
            entry.rrf_raw += base;
            entry.rrf_boosted += boosted;
            entry.arm_count += 1;
            entry.arms.push(format!("{}:#{}", name, idx + 1));
            if is_sem && raw_score > entry.best_sem {
                entry.best_sem = raw_score;
            }
            if is_temp {
                entry.in_temporal = true;
            }
        }
    };

    add_arm(&arm_bm25, "bm25", 1.0, false, false);
    add_arm(&arm_semantic, "semantic", semantic_divisor, true, false);
    add_arm(&arm_graph, "graph", graph_divisor, false, false);
    add_arm(&arm_temporal, "temporal", temporal_divisor, false, true);

    // Cross-signal reranking: RRF boosted + multi-arm consensus + observation/mental-model richness
    let mut scored: Vec<(u32, f64, CandidateAcc)> = acc_map
        .into_iter()
        .map(|(uid, acc)| {
            let u = &bank.units[uid as usize];
            let consensus_bonus = if acc.arm_count >= 2 {
                0.0045 * ((acc.arm_count - 1) as f64)
            } else {
                0.0
            };
            let network_bonus = match u.network {
                MemoryNetwork::MentalModel => if has_brief_intent { 0.018 } else { 0.004 },
                MemoryNetwork::Observation => 0.007 + (u.proof_count.min(6) as f64) * 0.001,
                MemoryNetwork::Experience => 0.005,
                MemoryNetwork::World => 0.0,
            };
            let temporal_flat_bonus = if temporal_constraint.is_some() && acc.in_temporal {
                0.012
            } else {
                0.0
            };
            // Slightly penalize generic background template facts when richer evidence exists
            let total = acc.rrf_boosted + consensus_bonus + network_bonus + temporal_flat_bonus + acc.best_sem * 0.006;
            (uid, total, acc)
        })
        .collect();

    scored.sort_by(|a, b| {
        b.1.partial_cmp(&a.1)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.0.cmp(&b.0))
    });

    // Collect top deduplicated recalled items, plus dedicated Mental Models and Observations
    let mut items: Vec<RecalledItem> = Vec::new();
    let mut mental_models: Vec<RecalledItem> = Vec::new();
    let mut observations: Vec<RecalledItem> = Vec::new();
    let mut seen_texts: HashSet<String> = HashSet::new();
    let mut top_entity_ids: Vec<String> = matched_entity_ids.clone();

    for (uid, final_score, acc) in scored.into_iter() {
        let u = &bank.units[uid as usize];
        let dedup_key = u.text.to_lowercase();
        if !seen_texts.insert(dedup_key) {
            continue;
        }
        for eid in &u.entity_ids {
            if top_entity_ids.len() < 8 && !top_entity_ids.contains(eid) {
                top_entity_ids.push(eid.clone());
            }
        }
        let item = RecalledItem {
            id: u.id.clone(),
            network: u.network.as_str().to_string(),
            subject_id: u.subject_id.clone(),
            subject_label: u.subject_label.clone(),
            attribute_key: u.attribute_key.clone(),
            text: u.text.clone(),
            date: u.date_str.clone(),
            proof_count: u.proof_count,
            score: (final_score * 10000.0).round() / 10000.0,
            rrf_score: (acc.rrf_raw * 10000.0).round() / 10000.0,
            arms: acc.arms,
            source_files: u.source_files.clone(),
        };
        match u.network {
            MemoryNetwork::MentalModel if mental_models.len() < 3 => mental_models.push(item.clone()),
            MemoryNetwork::Observation if observations.len() < 5 => observations.push(item.clone()),
            _ => {}
        }
        if items.len() < limit {
            items.push(item);
        }
        if items.len() >= limit && mental_models.len() >= 3 && observations.len() >= 5 {
            break;
        }
    }

    // Ensure directly matched entities always include their O(1) standing Mental Model!
    for eid in &matched_entity_ids {
        if mental_models.len() >= 3 {
            break;
        }
        if let Some(&mm_uid) = bank.mental_model_by_entity.get(eid) {
            let u = &bank.units[mm_uid as usize];
            if !mental_models.iter().any(|m| m.id == u.id) {
                mental_models.push(RecalledItem {
                    id: u.id.clone(),
                    network: "mental_model".into(),
                    subject_id: u.subject_id.clone(),
                    subject_label: u.subject_label.clone(),
                    attribute_key: "mental_model".into(),
                    text: u.text.clone(),
                    date: u.date_str.clone(),
                    proof_count: u.proof_count,
                    score: 1.0,
                    rrf_score: 0.0,
                    arms: vec!["mental_model:direct".into()],
                    source_files: u.source_files.clone(),
                });
            }
        }
    }

    // Collect relevant causal chains touching recalled entities
    let top_entity_set: HashSet<&str> = top_entity_ids.iter().map(|s| s.as_str()).collect();
    let mut causal_chains: Vec<String> = Vec::new();
    for cl in &bank.causal_links {
        let s1 = bank.units[cl.from_unit].subject_id.as_str();
        let s2 = bank.units[cl.to_unit].subject_id.as_str();
        if top_entity_set.contains(s1) || top_entity_set.contains(s2) {
            let line = format!("[{}] {}", cl.relation, cl.description);
            if !causal_chains.contains(&line) {
                causal_chains.push(line);
                if causal_chains.len() >= 4 {
                    break;
                }
            }
        }
    }

    // Multi-hop entity join paths when >= 2 entities appear in query/recall
    let join_paths = if matched_entity_ids.len() >= 2 {
        crate::ontology::query_ontology(compiled, query, 4).join_paths
    } else {
        vec![]
    };

    // Assemble crisp, provenance-cited Hindsight Context Block for Mantu Intelligence & Ask
    let mut sections: Vec<String> = Vec::new();
    if let Some(ref tc) = temporal_constraint {
        sections.push(format!("Temporal window matched: {}", tc.label));
    }
    if !mental_models.is_empty() {
        let mut blk = vec!["Hindsight Mental Models (standing entity synthesis):".to_string()];
        for mm in &mental_models {
            blk.push(format!("- {}", mm.text));
        }
        sections.push(blk.join("\n"));
    }
    if !observations.is_empty() {
        let mut blk = vec!["Consolidated Observations (current state + evolution history):".to_string()];
        for obs in &observations {
            let src = if obs.source_files.is_empty() {
                String::new()
            } else {
                format!(" [{}]", obs.source_files[0])
            };
            blk.push(format!("- {}{}", obs.text, src));
        }
        sections.push(blk.join("\n"));
    }
    if !causal_chains.is_empty() {
        let mut blk = vec!["Causal links (why things changed or stalled):".to_string()];
        for c in &causal_chains {
            blk.push(format!("- {}", c));
        }
        sections.push(blk.join("\n"));
    }
    if !join_paths.is_empty() {
        let mut blk = vec!["Connected entity paths:".to_string()];
        for jp in &join_paths {
            blk.push(format!("- {}", jp));
        }
        sections.push(blk.join("\n"));
    }
    if !items.is_empty() {
        let mut blk = vec!["Top recalled memories (4-way RRF: BM25 + Semantic + Graph + Temporal):".to_string()];
        for it in items.iter().take(6) {
            if it.network == "mental_model" || it.network == "observation" {
                continue;
            }
            let src = if it.source_files.is_empty() {
                String::new()
            } else {
                format!(" [{}]", it.source_files[0])
            };
            blk.push(format!("- [{}] {}{}", it.network, it.text, src));
        }
        if blk.len() > 1 {
            sections.push(blk.join("\n"));
        }
    }

    HindsightRecallResult {
        items,
        mental_models,
        observations,
        causal_chains,
        join_paths,
        temporal_window: temporal_constraint.map(|t| t.label),
        strategy_boosts,
        context_block: sections.join("\n\n"),
        recall_ms: (t0.elapsed().as_secs_f64() * 1000.0 * 100.0).round() / 100.0,
        total_units: n_docs,
    }
}

// ── JSON Serialization ────────────────────────────────────────────────────────────────────────

fn item_to_json(it: &RecalledItem) -> Json {
    let mut m = BTreeMap::new();
    m.insert("id".into(), Json::Str(it.id.clone()));
    m.insert("network".into(), Json::Str(it.network.clone()));
    m.insert("subjectId".into(), Json::Str(it.subject_id.clone()));
    m.insert("subjectLabel".into(), Json::Str(it.subject_label.clone()));
    m.insert("attributeKey".into(), Json::Str(it.attribute_key.clone()));
    m.insert("text".into(), Json::Str(it.text.clone()));
    m.insert("date".into(), Json::Str(it.date.clone()));
    m.insert("proofCount".into(), Json::Num(it.proof_count as f64));
    m.insert("score".into(), Json::Num(it.score));
    m.insert("rrfScore".into(), Json::Num(it.rrf_score));
    m.insert(
        "arms".into(),
        Json::Arr(it.arms.iter().map(|s| Json::Str(s.clone())).collect()),
    );
    m.insert(
        "sourceFiles".into(),
        Json::Arr(it.source_files.iter().map(|s| Json::Str(s.clone())).collect()),
    );
    Json::Obj(m)
}

pub fn recall_to_json(res: &HindsightRecallResult) -> Json {
    let mut m = BTreeMap::new();
    m.insert("ok".into(), Json::Bool(true));
    m.insert("engine".into(), Json::Str("rust-hindsight-engine".into()));
    m.insert("recallMs".into(), Json::Num(res.recall_ms));
    m.insert("totalUnits".into(), Json::Num(res.total_units as f64));
    m.insert(
        "temporalWindow".into(),
        match &res.temporal_window {
            Some(w) => Json::Str(w.clone()),
            None => Json::Null,
        },
    );
    m.insert(
        "strategyBoosts".into(),
        Json::Arr(res.strategy_boosts.iter().map(|s| Json::Str(s.clone())).collect()),
    );
    m.insert("items".into(), Json::Arr(res.items.iter().map(item_to_json).collect()));
    m.insert(
        "mentalModels".into(),
        Json::Arr(res.mental_models.iter().map(item_to_json).collect()),
    );
    m.insert(
        "observations".into(),
        Json::Arr(res.observations.iter().map(item_to_json).collect()),
    );
    m.insert(
        "causalChains".into(),
        Json::Arr(res.causal_chains.iter().map(|s| Json::Str(s.clone())).collect()),
    );
    m.insert(
        "joinPaths".into(),
        Json::Arr(res.join_paths.iter().map(|s| Json::Str(s.clone())).collect()),
    );
    m.insert("contextBlock".into(), Json::Str(res.context_block.clone()));
    Json::Obj(m)
}

pub fn mental_models_to_json(bank: &HindsightBank, limit: usize) -> Json {
    let mut models: Vec<&MemoryUnit> = bank
        .units
        .iter()
        .filter(|u| u.network == MemoryNetwork::MentalModel)
        .collect();
    models.sort_by(|a, b| b.proof_count.cmp(&a.proof_count).then_with(|| a.subject_label.cmp(&b.subject_label)));
    models.truncate(limit.clamp(1, 50));

    let arr: Vec<Json> = models
        .into_iter()
        .map(|u| {
            let mut o = BTreeMap::new();
            o.insert("id".into(), Json::Str(u.id.clone()));
            o.insert("subjectId".into(), Json::Str(u.subject_id.clone()));
            o.insert("subjectLabel".into(), Json::Str(u.subject_label.clone()));
            o.insert("subjectKind".into(), Json::Str(u.subject_kind.clone()));
            o.insert("text".into(), Json::Str(u.text.clone()));
            o.insert("date".into(), Json::Str(u.date_str.clone()));
            o.insert("proofCount".into(), Json::Num(u.proof_count as f64));
            o.insert(
                "sourceFiles".into(),
                Json::Arr(u.source_files.iter().map(|s| Json::Str(s.clone())).collect()),
            );
            Json::Obj(o)
        })
        .collect();

    let mut m = BTreeMap::new();
    m.insert("ok".into(), Json::Bool(true));
    m.insert("engine".into(), Json::Str("rust-hindsight-engine".into()));
    m.insert("count".into(), Json::Num(arr.len() as f64));
    m.insert("totalUnits".into(), Json::Num(bank.units.len() as f64));
    m.insert("buildMs".into(), Json::Num(bank.build_ms));
    m.insert("mentalModels".into(), Json::Arr(arr));
    Json::Obj(m)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ontology::{compile_ontology, EntityNode, KnowledgeEdge};

    fn sample_bank() -> (CompiledOntology, HindsightBank) {
        let nodes = vec![
            EntityNode {
                id: "account:globalbank".into(),
                kind: "account".into(),
                label: "GlobalBank SA".into(),
                aliases: vec!["GlobalBank".into()],
                description: "Tier-1 European banking client".into(),
                certified: true,
                occurred_on: None,
                meetings: vec!["2026-09-24-sec.md".into()],
            },
            EntityNode {
                id: "person:jean-luc".into(),
                kind: "person".into(),
                label: "Jean-Luc Moreau".into(),
                aliases: vec!["Jean-Luc".into()],
                description: "CISO at GlobalBank SA".into(),
                certified: true,
                occurred_on: None,
                meetings: vec!["2026-09-24-sec.md".into()],
            },
            EntityNode {
                id: "deal:gb-cloud".into(),
                kind: "deal".into(),
                label: "GlobalBank Core Cloud Migration".into(),
                aliases: vec!["GB Cloud".into()],
                description: "Slipped from Q3 to Q4 due to ISO27001 security review".into(),
                certified: true,
                occurred_on: None,
                meetings: vec!["2026-09-24-sec.md".into(), "2026-10-15-exec.md".into()],
            },
        ];
        let edges = vec![
            KnowledgeEdge {
                from: "person:jean-luc".into(),
                to: "deal:gb-cloud".into(),
                kind: "blocks_on_security".into(),
                confidence: "EXTRACTED".into(),
                weight: 3,
                meetings: vec!["2026-09-24-sec.md".into()],
                reason: "ISO27001 data residency sign-off".into(),
            },
        ];
        let readings = vec![
            AttributeReading {
                id: "r1".into(),
                subject_id: "deal:gb-cloud".into(),
                subject_label: "GlobalBank Core Cloud Migration".into(),
                attribute_key: "amount".into(),
                value: "1.2M EUR".into(),
                date: "2026-06-12".into(),
                order_index: 1,
                source_file: "2026-06-12-steerco.md".into(),
                quote: "Initial scope 1.2M EUR".into(),
                unrealised: false,
                certified: true,
            },
            AttributeReading {
                id: "r2".into(),
                subject_id: "deal:gb-cloud".into(),
                subject_label: "GlobalBank Core Cloud Migration".into(),
                attribute_key: "amount".into(),
                value: "2.4M EUR".into(),
                date: "2026-10-15".into(),
                order_index: 4,
                source_file: "2026-10-15-exec.md".into(),
                quote: "Expanded to 2.4M EUR with FinOps".into(),
                unrealised: false,
                certified: true,
            },
            AttributeReading {
                id: "r3".into(),
                subject_id: "person:jean-luc".into(),
                subject_label: "Jean-Luc Moreau".into(),
                attribute_key: "commitment".into(),
                value: "Tony owes SOC2 addendum by 2026-10-05".into(),
                date: "2026-09-24".into(),
                order_index: 3,
                source_file: "2026-09-24-sec.md".into(),
                quote: "Tony committed to send SOC2 Type II addendum".into(),
                unrealised: false,
                certified: true,
            },
            AttributeReading {
                id: "r4".into(),
                subject_id: "deal:gb-cloud".into(),
                subject_label: "GlobalBank Core Cloud Migration".into(),
                attribute_key: "risk".into(),
                value: "ISO27001 data residency blocker raised by Jean-Luc Moreau".into(),
                date: "2026-09-24".into(),
                order_index: 3,
                source_file: "2026-09-24-sec.md".into(),
                quote: "CISO blocked sign-off pending EU data residency".into(),
                unrealised: false,
                certified: true,
            },
        ];
        let compiled = compile_ontology(1, nodes, edges, readings.clone(), 0.9);
        let bank = build_hindsight_bank(&compiled, &readings);
        (compiled, bank)
    }

    #[test]
    fn recalls_commitments_without_exact_entity_slug() {
        let (compiled, bank) = sample_bank();
        let res = recall_hindsight(
            &bank,
            &compiled,
            "Who owes deliverables on security compliance?",
            8,
            Some("2026-11-01"),
        );
        assert!(res.context_block.contains("SOC2"), "got: {}", res.context_block);
        assert!(res.context_block.contains("Tony"), "got: {}", res.context_block);
    }

    #[test]
    fn recalls_french_typo_query_via_trigram_and_concepts() {
        let (compiled, bank) = sample_bank();
        let res = recall_hindsight(
            &bank,
            &compiled,
            "Quels sont les risques et blocages securite chez GlobleBank?",
            8,
            Some("2026-11-01"),
        );
        assert!(res.context_block.contains("ISO27001"), "got: {}", res.context_block);
        assert!(res.context_block.contains("GlobalBank"), "got: {}", res.context_block);
    }

    #[test]
    fn extracts_temporal_windows_for_quarters_months_and_relative() {
        let q3 = extract_temporal_constraint("What happened in Q3 2026?", Some("2026-11-01")).unwrap();
        assert_eq!(q3.label, "Q3 2026");
        assert_eq!(q3.start_day, days_from_ymd(2026, 7, 1));
        assert_eq!(q3.end_day, days_from_ymd(2026, 9, 30));

        let oct = extract_temporal_constraint("What changed in October 2026?", Some("2026-11-01")).unwrap();
        assert_eq!(oct.label, "2026-10");
        assert_eq!(oct.start_day, days_from_ymd(2026, 10, 1));
        assert_eq!(oct.end_day, days_from_ymd(2026, 10, 31));

        let last_m = extract_temporal_constraint("What happened last month?", Some("2026-11-01")).unwrap();
        assert_eq!(last_m.start_day, days_from_ymd(2026, 10, 1));

        // Multi-byte UTF-8 and impossible calendar dates must never panic
        assert!(parse_iso_date("2026-10-0é").is_none());
        assert!(parse_iso_date("2026-02-31").is_none());
        let utf8_q = extract_temporal_constraint("2026-0é test", Some("2026-11-01"));
        assert_eq!(utf8_q.map(|t| t.label).as_deref(), Some("year 2026"));
    }

    #[test]
    fn memory_defense_scrubs_secrets() {
        let clean = scrub_secrets("Use key sk-1234567890abcdef1234 and ghp_abcdefghijklmnop1234");
        assert!(!clean.contains("sk-1234567890"));
        assert!(!clean.contains("ghp_abcdef"));
        assert!(clean.contains("[REDACTED:api_key]"));
        assert!(clean.contains("[REDACTED:github_token]"));
    }

    #[test]
    fn builds_mental_models_and_consolidated_observations() {
        let (compiled, bank) = sample_bank();
        let res = recall_hindsight(
            &bank,
            &compiled,
            "Brief me on everything I need to know before meeting Jean-Luc Moreau",
            8,
            Some("2026-11-01"),
        );
        assert!(!res.mental_models.is_empty());
        assert!(res.context_block.contains("Mental Model"));
        assert!(res.context_block.contains("CISO"));
    }

    #[test]
    fn incremental_retain_is_immediately_recallable() {
        let (compiled, mut bank) = sample_bank();
        retain_memory_unit(
            &mut bank,
            MemoryNetwork::Experience,
            "deal:gb-cloud".into(),
            "GlobalBank Core Cloud Migration".into(),
            "decision".into(),
            "Board approved quantum-safe HSM encryption module on 2026-11-18".into(),
            "2026-11-18".into(),
            "2026-11-18-board.md".into(),
        );
        let res = recall_hindsight(&bank, &compiled, "quantum-safe HSM", 5, Some("2026-11-20"));
        assert!(res.context_block.contains("quantum-safe HSM"));
    }
}
