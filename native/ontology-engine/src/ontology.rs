//! NVIDIA Auto-Ontology inspired high-performance Rust semantic engine for Mantu Intelligence.
//!
//! Implements the five core Auto-Ontology algorithms in zero-dependency native Rust:
//! 1. Conservative same-type Union-Find entity canonicalization (`consolidate.py`, threshold >= 0.90)
//! 2. Deterministic zero-LLM semantic edge derivation (`derive.py`: `supersedes`, `contradicts`, `precedes`)
//! 3. Arithmetic structural graph audit (`audit.py`: self-loops, antisymmetric mutuals, misdated orderings, dedupe)
//! 4. Arrow-path relation indexing, BFS multi-hop join discovery (`find_join_path`), answerability coverage,
//!    and `note.py`-ordered grounded context rendering (supersedes -> contradicts -> timeline -> knowledge paths)
//! 5. Apache Ossie-compatible portable YAML export.

use crate::json::Json;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};

pub const DEFAULT_CONSOLIDATE_THRESHOLD: f64 = 0.90;
pub const MAX_EVENT_PAIRS: usize = 600;
const MAX_JOIN_HOPS: usize = 3;
const MAX_QUERY_PATHS: usize = 12;

const CORPORATE_SUFFIXES: &[&str] = &[
    "inc", "incorporated", "llc", "ltd", "limited", "corp", "corporation", "co", "company", "sas",
    "sarl", "sa", "gmbh", "ag", "plc", "bv", "nv", "srl", "spa", "pty", "group", "holdings",
];

const STOPWORDS: &[&str] = &[
    "the", "and", "for", "with", "from", "that", "this", "what", "who", "when", "where", "which",
    "how", "why", "are", "was", "were", "have", "has", "had", "been", "being", "about", "into",
    "over", "under", "between", "does", "did", "can", "could", "would", "should", "will", "shall",
    "our", "your", "their", "his", "her", "its", "they", "them", "you", "not", "but", "all",
    "any", "some", "tell", "show", "give", "find", "know", "said", "says", "status", "update",
];

#[derive(Debug, Clone)]
pub struct EntityNode {
    pub id: String,
    pub kind: String, // "person" | "account" | "deal" | "meeting" | "topic"
    pub label: String,
    pub aliases: Vec<String>,
    pub description: String,
    pub certified: bool,
    pub occurred_on: Option<String>, // YYYY-MM-DD
    pub meetings: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct KnowledgeEdge {
    pub from: String,
    pub to: String,
    pub kind: String,
    pub confidence: String, // "EXTRACTED" | "INFERRED" | "AMBIGUOUS"
    pub weight: usize,
    pub meetings: Vec<String>,
    pub reason: String,
}

#[derive(Debug, Clone)]
pub struct AttributeReading {
    pub id: String,
    pub subject_id: String,
    pub subject_label: String,
    pub attribute_key: String,
    pub value: String,
    pub date: String,       // YYYY-MM-DD
    pub order_index: usize, // chronological sequence
    pub source_file: String,
    pub quote: String,
    pub unrealised: bool, // target/proposed — excluded from supersedes chain
    pub certified: bool,
}

#[derive(Debug, Clone)]
pub struct SemanticEdge {
    pub source_id: String,
    pub target_id: String,
    pub role: String, // "supersedes" | "contradicts" | "precedes"
    pub subject_id: String,
    pub subject_label: String,
    pub attribute_key: String,
    pub current_value: String,
    pub previous_value: String,
    pub reason: String,
    pub source_files: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct MergeRecord {
    pub kind: String,
    pub canonical_id: String,
    pub canonical_label: String,
    pub duplicate_ids: Vec<String>,
    pub similarity: f64,
}

#[derive(Debug, Clone, Default)]
pub struct AuditReport {
    pub loops_removed: usize,
    pub mutual_resolved: usize,
    pub misdated_removed: usize,
    pub duplicates_merged: usize,
    pub dangling_removed: usize,
    pub merges_applied: usize,
    pub revisions_derived: usize,
    pub contradictions_detected: usize,
    pub precedes_derived: usize,
}

#[allow(dead_code)]
#[derive(Debug, Clone)]
pub struct PathRow {
    pub id: String,
    pub layer: String, // "knowledge" | "semantic"
    pub role: String,
    pub source_id: String,
    pub target_id: String,
    pub text: String,
    pub tokens: HashSet<String>,
    pub source_files: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct CompiledOntology {
    pub revision: u64,
    pub nodes: Vec<EntityNode>,
    pub edges: Vec<KnowledgeEdge>,
    pub semantic_edges: Vec<SemanticEdge>,
    pub merges: Vec<MergeRecord>,
    pub alias_to_canonical: BTreeMap<String, String>,
    pub audit: AuditReport,
    pub paths: Vec<PathRow>,
    pub compile_ms: f64,
}

#[derive(Debug, Clone)]
pub struct QueryResult {
    pub coverage: f64,
    pub matched_terms: Vec<String>,
    pub missing_terms: Vec<String>,
    pub matched_entities: Vec<String>,
    pub join_paths: Vec<String>,
    pub revisions: Vec<String>,
    pub contradictions: Vec<String>,
    pub timeline: Vec<String>,
    pub knowledge_paths: Vec<String>,
    pub note_block: String,
    pub query_ms: f64,
}

// ── Text normalization, ISO date math & trigram cosine ───────────────────────────────────────

pub fn normalize_name(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut prev_space = true;
    for ch in raw.chars() {
        let lower = match ch {
            'À' | 'Á' | 'Â' | 'Ã' | 'Ä' | 'Å' | 'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' => 'a',
            'Ç' | 'ç' => 'c',
            'È' | 'É' | 'Ê' | 'Ë' | 'è' | 'é' | 'ê' | 'ë' => 'e',
            'Ì' | 'Í' | 'Î' | 'Ï' | 'ì' | 'í' | 'î' | 'ï' => 'i',
            'Ñ' | 'ñ' => 'n',
            'Ò' | 'Ó' | 'Ô' | 'Õ' | 'Ö' | 'ò' | 'ó' | 'ô' | 'õ' | 'ö' => 'o',
            'Ù' | 'Ú' | 'Û' | 'Ü' | 'ù' | 'ú' | 'û' | 'ü' => 'u',
            'Ý' | 'ý' | 'ÿ' => 'y',
            'Ł' | 'ł' => 'l',
            'Ş' | 'ş' => 's',
            'Ğ' | 'ğ' => 'g',
            'İ' | 'ı' => 'i',
            c => c,
        };
        if lower.is_ascii_alphanumeric() {
            out.push(lower.to_ascii_lowercase());
            prev_space = false;
        } else if lower.is_alphanumeric() {
            for lc in lower.to_lowercase() {
                out.push(lc);
            }
            prev_space = false;
        } else if !prev_space {
            out.push(' ');
            prev_space = true;
        }
    }
    out.trim().to_string()
}

fn core_words(norm: &str, strip_corp: bool) -> Vec<String> {
    let mut words: Vec<String> = norm
        .split_whitespace()
        .filter(|w| !w.is_empty())
        .map(|w| w.to_string())
        .collect();
    if strip_corp && words.len() > 1 {
        while words.len() > 1
            && CORPORATE_SUFFIXES.contains(&words.last().map(|s| s.as_str()).unwrap_or(""))
        {
            words.pop();
        }
    }
    words
}

/// NVIDIA Auto-Ontology `consolidate.py:_shares_a_name` + corporate-suffix canonicalization.
/// Single-word names never match by containment alone (prevents "cache" merging into "cache strategy"),
/// EXCEPT when stripping a trailing legal suffix leaves identical core words (e.g. "Stripe" == "Stripe Inc").
fn shares_a_name(kind: &str, left_norm: &str, right_norm: &str) -> bool {
    if left_norm.is_empty() || right_norm.is_empty() {
        return false;
    }
    if left_norm == right_norm {
        return true;
    }
    let strip_corp = kind == "account" || kind == "organization";
    let lw = core_words(left_norm, strip_corp);
    let rw = core_words(right_norm, strip_corp);
    if strip_corp && lw == rw && !lw.is_empty() {
        return true;
    }
    let lset: HashSet<&str> = lw.iter().map(|s| s.as_str()).collect();
    let rset: HashSet<&str> = rw.iter().map(|s| s.as_str()).collect();
    if lset.len() < 2 || rset.len() < 2 {
        return false;
    }
    lset.is_subset(&rset) || rset.is_subset(&lset)
}

fn trigram_vec(s: &str) -> HashMap<[u8; 3], f64> {
    let padded = format!("  {}  ", s);
    let b = padded.as_bytes();
    let mut map: HashMap<[u8; 3], f64> = HashMap::new();
    if b.len() < 3 {
        return map;
    }
    for win in b.windows(3) {
        let key = [win[0], win[1], win[2]];
        *map.entry(key).or_insert(0.0) += 1.0;
    }
    map
}

fn cosine_trigram(left: &str, right: &str) -> f64 {
    if left == right {
        return 1.0;
    }
    let lv = trigram_vec(left);
    let rv = trigram_vec(right);
    if lv.is_empty() || rv.is_empty() {
        return 0.0;
    }
    let mut dot = 0.0;
    let mut ln = 0.0;
    let mut rn = 0.0;
    for (k, v) in &lv {
        ln += v * v;
        if let Some(rv_val) = rv.get(k) {
            dot += v * rv_val;
        }
    }
    for v in rv.values() {
        rn += v * v;
    }
    let denom = ln.sqrt() * rn.sqrt();
    if denom == 0.0 {
        0.0
    } else {
        dot / denom
    }
}

fn parse_ascii_digits(bytes: &[u8]) -> Option<i64> {
    let mut acc: i64 = 0;
    for &b in bytes {
        if !b.is_ascii_digit() {
            return None;
        }
        acc = acc * 10 + (b - b'0') as i64;
    }
    Some(acc)
}

fn days_in_month(y: i64, m: i64) -> i64 {
    match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0) {
                29
            } else {
                28
            }
        }
        _ => 0,
    }
}

/// Parses `YYYY-MM-DD` (or ISO timestamp prefix) strictly from ASCII digit bytes (UTF-8 panic-free)
/// and validates real calendar days including leap years (rejects bogus dates like `2026-02-31`).
pub fn parse_iso_days(raw: &str) -> Option<i64> {
    let bytes = raw.trim().as_bytes();
    if bytes.len() < 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return None;
    }
    let y = parse_ascii_digits(&bytes[0..4])?;
    let m = parse_ascii_digits(&bytes[5..7])?;
    let d = parse_ascii_digits(&bytes[8..10])?;
    if !(1..=12).contains(&m) || d < 1 || d > days_in_month(y, m) {
        return None;
    }
    let y_adj = y - if m <= 2 { 1 } else { 0 };
    let era = if y_adj >= 0 { y_adj } else { y_adj - 399 } / 400;
    let yoe = y_adj - era * 400;
    let mp = m + if m > 2 { -3 } else { 9 };
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some(era * 146097 + doe - 719468)
}

fn confidence_rank(c: &str) -> u8 {
    match c {
        "EXTRACTED" => 3,
        "INFERRED" => 2,
        "AMBIGUOUS" => 1,
        _ => 0,
    }
}

fn is_antisymmetric_role(role: &str) -> bool {
    matches!(
        role,
        "has_component"
            | "builds"
            | "supersedes"
            | "precedes"
            | "covers"
            | "works_at"
            | "works-at"
            | "owns"
            | "belongs_to"
            | "belongs-to"
            | "has_deal"
            | "has-deal"
            | "reports_to"
            | "reports-to"
    )
}

fn is_protected_kind(kind: &str) -> bool {
    matches!(kind, "timestamp" | "subject" | "meeting" | "date")
}

// ── Pillar 1: Conservative Same-Type Entity Canonicalization ─────────────────────────────────

struct UnionFind {
    parent: Vec<usize>,
}

impl UnionFind {
    fn new(n: usize) -> Self {
        Self {
            parent: (0..n).collect(),
        }
    }
    fn find(&mut self, mut x: usize) -> usize {
        while self.parent[x] != x {
            self.parent[x] = self.parent[self.parent[x]];
            x = self.parent[x];
        }
        x
    }
    fn union(&mut self, a: usize, b: usize) -> usize {
        let ra = self.find(a);
        let rb = self.find(b);
        if ra != rb {
            self.parent[rb] = ra;
        }
        ra
    }
}

fn consolidate_entities(
    nodes: Vec<EntityNode>,
    edges: &mut Vec<KnowledgeEdge>,
    readings: &mut Vec<AttributeReading>,
    threshold: f64,
) -> (Vec<EntityNode>, Vec<MergeRecord>, BTreeMap<String, String>) {
    if nodes.len() < 2 {
        return (nodes, Vec::new(), BTreeMap::new());
    }

    let mut degree: HashMap<String, usize> = HashMap::new();
    for e in edges.iter() {
        *degree.entry(e.from.clone()).or_insert(0) += 1;
        *degree.entry(e.to.clone()).or_insert(0) += 1;
    }

    let mut by_kind: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    for (idx, n) in nodes.iter().enumerate() {
        if !is_protected_kind(&n.kind) {
            by_kind.entry(n.kind.clone()).or_default().push(idx);
        }
    }

    let norm_labels: Vec<String> = nodes.iter().map(|n| normalize_name(&n.label)).collect();
    let alias_sets: Vec<HashSet<String>> = nodes
        .iter()
        .enumerate()
        .map(|(i, n)| {
            let mut set = HashSet::new();
            if !norm_labels[i].is_empty() {
                set.insert(norm_labels[i].clone());
            }
            for a in &n.aliases {
                let na = normalize_name(a);
                if !na.is_empty() {
                    set.insert(na);
                }
            }
            set
        })
        .collect();

    let mut uf = UnionFind::new(nodes.len());
    let mut cluster_sim: HashMap<usize, f64> = HashMap::new();

    for (kind, idxs) in &by_kind {
        if idxs.len() < 2 {
            continue;
        }
        let strip_corp = kind == "account" || kind == "organization";
        // Inverted blocking index: only compare pairs that share a core word or normalized alias!
        // Reduces 10k-entity consolidation from O(N^2) (50M pairs) to near-linear O(N).
        let mut blocks: HashMap<String, Vec<usize>> = HashMap::new();
        for &idx in idxs {
            for w in core_words(&norm_labels[idx], strip_corp) {
                if w.len() >= 2 {
                    blocks.entry(w).or_default().push(idx);
                }
            }
            for al in &alias_sets[idx] {
                blocks.entry(format!("@{}", al)).or_default().push(idx);
            }
        }
        let mut checked_pairs: HashSet<(usize, usize)> = HashSet::new();
        const MAX_BLOCK_BUCKET: usize = 64;
        const MAX_PAIRS_PER_KIND: usize = 50_000;

        'block_loop: for bucket in blocks.values() {
            if bucket.len() < 2 || bucket.len() > MAX_BLOCK_BUCKET {
                continue;
            }
            for a_pos in 0..bucket.len() {
                let i = bucket[a_pos];
                for &j in &bucket[a_pos + 1..] {
                    if i == j {
                        continue;
                    }
                    let pair = if i < j { (i, j) } else { (j, i) };
                    if !checked_pairs.insert(pair) {
                        continue;
                    }
                    if checked_pairs.len() > MAX_PAIRS_PER_KIND {
                        break 'block_loop;
                    }
                    // Explicit alias overlap merges deterministically with similarity 1.0
                    let alias_match = !alias_sets[i].is_disjoint(&alias_sets[j]);
                    let sim = if alias_match {
                        1.0
                    } else {
                        if !shares_a_name(kind, &norm_labels[i], &norm_labels[j]) {
                            continue;
                        }
                        let l_core = core_words(&norm_labels[i], strip_corp).join(" ");
                        let r_core = core_words(&norm_labels[j], strip_corp).join(" ");
                        if strip_corp && l_core == r_core && !l_core.is_empty() {
                            1.0
                        } else {
                            let s = cosine_trigram(&norm_labels[i], &norm_labels[j]);
                            if s < threshold {
                                let shorter = l_core.len().min(r_core.len()) as f64;
                                let longer = l_core.len().max(r_core.len()) as f64;
                                if longer > 0.0 && (shorter / longer) >= 0.72 && s >= 0.78 {
                                    s
                                } else {
                                    continue;
                                }
                            } else {
                                s
                            }
                        }
                    };
                    let root = uf.union(i, j);
                    let cur = cluster_sim.entry(root).or_insert(0.0);
                    if sim > *cur {
                        *cur = sim;
                    }
                }
            }
        }
    }

    let mut clusters: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
    for i in 0..nodes.len() {
        let root = uf.find(i);
        clusters.entry(root).or_default().push(i);
    }

    let mut merged_nodes: Vec<EntityNode> = Vec::with_capacity(clusters.len());
    let mut merges: Vec<MergeRecord> = Vec::new();
    let mut id_remap: BTreeMap<String, String> = BTreeMap::new();

    for (root, mut members) in clusters {
        if members.len() == 1 {
            merged_nodes.push(nodes[members[0]].clone());
            continue;
        }
        // Canonical choice (NVIDIA consolidate.py:206):
        // 1) certified beats uncertified, 2) highest graph degree, 3) longest name, 4) lexicographic id
        members.sort_by(|&a, &b| {
            let na = &nodes[a];
            let nb = &nodes[b];
            nb.certified
                .cmp(&na.certified)
                .then_with(|| {
                    degree
                        .get(&nb.id)
                        .copied()
                        .unwrap_or(0)
                        .cmp(&degree.get(&na.id).copied().unwrap_or(0))
                })
                .then_with(|| nb.label.len().cmp(&na.label.len()))
                .then_with(|| na.id.cmp(&nb.id))
        });

        let canon_idx = members[0];
        let mut canon = nodes[canon_idx].clone();
        let mut alias_seen: BTreeSet<String> = canon.aliases.iter().cloned().collect();
        let mut mtg_seen: BTreeSet<String> = canon.meetings.iter().cloned().collect();
        let mut dup_ids: Vec<String> = Vec::new();

        let mut desc_seen: HashSet<String> = HashSet::new();
        if !canon.description.is_empty() {
            desc_seen.insert(canon.description.clone());
        }
        for &dup_idx in &members[1..] {
            let dup = &nodes[dup_idx];
            dup_ids.push(dup.id.clone());
            id_remap.insert(dup.id.clone(), canon.id.clone());
            if dup.label != canon.label && alias_seen.insert(dup.label.clone()) {
                canon.aliases.push(dup.label.clone());
            }
            for a in &dup.aliases {
                if a != &canon.label && alias_seen.insert(a.clone()) {
                    canon.aliases.push(a.clone());
                }
            }
            for m in &dup.meetings {
                if mtg_seen.insert(m.clone()) {
                    canon.meetings.push(m.clone());
                }
            }
            if !dup.description.is_empty()
                && canon.description.len() < 512
                && desc_seen.insert(dup.description.clone())
            {
                if !canon.description.is_empty() {
                    canon.description.push(' ');
                }
                let budget = 512usize.saturating_sub(canon.description.len());
                for ch in dup.description.chars() {
                    if ch.len_utf8() > budget.saturating_sub(0)
                        || canon.description.len() + ch.len_utf8() > 512
                    {
                        break;
                    }
                    canon.description.push(ch);
                }
            }
            if canon.occurred_on.is_none() {
                canon.occurred_on = dup.occurred_on.clone();
            }
            canon.certified = canon.certified || dup.certified;
        }

        merges.push(MergeRecord {
            kind: canon.kind.clone(),
            canonical_id: canon.id.clone(),
            canonical_label: canon.label.clone(),
            duplicate_ids: dup_ids,
            similarity: cluster_sim.get(&root).copied().unwrap_or(1.0),
        });
        merged_nodes.push(canon);
    }

    if !id_remap.is_empty() {
        let canon_labels: HashMap<String, String> = merged_nodes
            .iter()
            .map(|n| (n.id.clone(), n.label.clone()))
            .collect();
        for e in edges.iter_mut() {
            if let Some(target) = id_remap.get(&e.from) {
                e.from = target.clone();
            }
            if let Some(target) = id_remap.get(&e.to) {
                e.to = target.clone();
            }
        }
        for r in readings.iter_mut() {
            if let Some(target) = id_remap.get(&r.subject_id) {
                r.subject_id = target.clone();
                if let Some(lbl) = canon_labels.get(target) {
                    r.subject_label = lbl.clone();
                }
            }
        }
    }

    (merged_nodes, merges, id_remap)
}

// ── Pillar 2: Zero-LLM Deterministic Semantic Edge Derivation ────────────────────────────────

fn derive_semantic_edges(
    nodes: &[EntityNode],
    readings: &[AttributeReading],
) -> (Vec<SemanticEdge>, usize, usize, usize) {
    let mut out: Vec<SemanticEdge> = Vec::new();
    let mut revisions_count = 0usize;
    let mut contradictions_count = 0usize;
    let mut precedes_count = 0usize;

    // 2A. Revisions (`supersedes`) and same-meeting conflicts (`contradicts`), mirroring derive.py:_revisions
    let mut grouped: BTreeMap<(String, String), Vec<&AttributeReading>> = BTreeMap::new();
    for r in readings {
        if r.unrealised {
            continue;
        }
        let key = r.attribute_key.trim().to_ascii_lowercase();
        let val = r.value.trim();
        if key.is_empty() || val.is_empty() {
            continue;
        }
        grouped
            .entry((key, r.subject_id.clone()))
            .or_default()
            .push(r);
    }

    let mut emitted_pairs: HashSet<(String, String)> = HashSet::new();

    for ((attr_key, subject_id), mut group) in grouped {
        group.sort_by(|a, b| {
            let da = parse_iso_days(&a.date).unwrap_or(i64::MIN);
            let db = parse_iso_days(&b.date).unwrap_or(i64::MIN);
            da.cmp(&db)
                .then_with(|| a.order_index.cmp(&b.order_index))
                .then_with(|| a.certified.cmp(&b.certified))
                .then_with(|| a.id.cmp(&b.id))
        });

        // Collapse consecutive identical values into runs (3000 -> 4800 -> 3000 stays 3 runs!)
        let mut runs: Vec<Vec<&AttributeReading>> = Vec::new();
        for item in group {
            let norm_v = item.value.trim().to_ascii_lowercase();
            let same_as_prev = runs
                .last()
                .and_then(|run| run.last())
                .map(|prev| prev.value.trim().to_ascii_lowercase() == norm_v)
                .unwrap_or(false);
            if same_as_prev {
                if let Some(last_run) = runs.last_mut() {
                    last_run.push(item);
                }
            } else {
                runs.push(vec![item]);
            }
        }

        for pair in runs.windows(2) {
            let replaced = &pair[0];
            let replacing = &pair[1];
            let later = replacing[0];
            let earlier = replaced[replaced.len() - 1];
            // Same meeting ONLY when both file and date agree (prevents recurring notes with different
            // dates from being misclassified as same-meeting contradictions).
            let same_date = !earlier.date.is_empty() && earlier.date == later.date;
            let same_meeting = (!earlier.source_file.is_empty()
                && earlier.source_file == later.source_file
                && (same_date || (earlier.date.is_empty() && later.date.is_empty())))
                || (earlier.order_index == later.order_index && same_date);

            let quote_suffix = if !later.quote.is_empty() {
                format!(" [quote: \"{}\"]", later.quote.chars().take(80).collect::<String>())
            } else {
                String::new()
            };
            let (src, dst, role, reason) = if same_meeting {
                (
                    earlier,
                    later,
                    "contradicts",
                    format!(
                        "both state '{}' for {} in the same meeting: '{}' vs '{}'",
                        attr_key, earlier.subject_label, earlier.value, later.value
                    ),
                )
            } else {
                (
                    later,
                    earlier,
                    "supersedes",
                    format!(
                        "both state '{}' for {}: '{}' ({}) replaced '{}' ({}){}",
                        attr_key,
                        later.subject_label,
                        later.value,
                        later.date,
                        earlier.value,
                        earlier.date,
                        quote_suffix
                    ),
                )
            };

            let edge_pair = (src.id.clone(), dst.id.clone());
            if !emitted_pairs.insert(edge_pair) {
                continue;
            }
            // Emit one canonical edge per adjacent run pair, unioning all source files across both runs.
            let mut files: BTreeSet<String> = BTreeSet::new();
            for item in replaced.iter().chain(replacing.iter()) {
                if !item.source_file.is_empty() {
                    files.insert(item.source_file.clone());
                }
            }
            if role == "supersedes" {
                revisions_count += 1;
            } else {
                contradictions_count += 1;
            }
            out.push(SemanticEdge {
                source_id: src.id.clone(),
                target_id: dst.id.clone(),
                role: role.to_string(),
                subject_id: subject_id.clone(),
                subject_label: later.subject_label.clone(),
                attribute_key: attr_key.clone(),
                current_value: later.value.clone(),
                previous_value: earlier.value.clone(),
                reason,
                source_files: files.into_iter().collect(),
            });
        }
    }

    // 2B. Temporal event ordering (`precedes`), mirroring derive.py:_orderings
    let mut dated: Vec<(&EntityNode, i64, &str)> = nodes
        .iter()
        .filter_map(|n| {
            let d_str = n.occurred_on.as_deref()?;
            let days = parse_iso_days(d_str)?;
            Some((n, days, d_str))
        })
        .collect();

    if dated.len() >= 2 {
        dated.sort_by(|a, b| a.1.cmp(&b.1).then_with(|| a.0.id.cmp(&b.0.id)));
        let total_pairs = dated.len() * (dated.len() - 1) / 2;
        if total_pairs <= MAX_EVENT_PAIRS {
            for i in 0..dated.len() {
                let (early_node, early_days, early_str) = dated[i];
                for &(late_node, late_days, late_str) in &dated[i + 1..] {
                    if early_days < late_days {
                        let diff = late_days - early_days;
                        precedes_count += 1;
                        out.push(SemanticEdge {
                            source_id: early_node.id.clone(),
                            target_id: late_node.id.clone(),
                            role: "precedes".to_string(),
                            subject_id: early_node.id.clone(),
                            subject_label: early_node.label.clone(),
                            attribute_key: "date".to_string(),
                            current_value: late_node.label.clone(),
                            previous_value: early_node.label.clone(),
                            reason: format!(
                                "{} is {} day(s) before {}",
                                early_str, diff, late_str
                            ),
                            source_files: early_node
                                .meetings
                                .iter()
                                .chain(late_node.meetings.iter())
                                .cloned()
                                .collect::<BTreeSet<_>>()
                                .into_iter()
                                .collect(),
                        });
                    }
                }
            }
        } else {
            // Fallback to consecutive chain past MAX_EVENT_PAIRS (strictly O(N))
            for win in dated.windows(2) {
                let (early_node, early_days, early_str) = win[0];
                let (late_node, late_days, late_str) = win[1];
                if early_days < late_days {
                    let diff = late_days - early_days;
                    precedes_count += 1;
                    out.push(SemanticEdge {
                        source_id: early_node.id.clone(),
                        target_id: late_node.id.clone(),
                        role: "precedes".to_string(),
                        subject_id: early_node.id.clone(),
                        subject_label: early_node.label.clone(),
                        attribute_key: "date".to_string(),
                        current_value: late_node.label.clone(),
                        previous_value: early_node.label.clone(),
                        reason: format!("{} is {} day(s) before {}", early_str, diff, late_str),
                        source_files: Vec::new(),
                    });
                }
            }
        }
    }

    (out, revisions_count, contradictions_count, precedes_count)
}

// ── Pillar 3: Arithmetic Structural Graph Audit (`audit.py:audit_structure`) ─────────────────

fn audit_and_clean_edges(
    nodes: &[EntityNode],
    raw_edges: Vec<KnowledgeEdge>,
    audit: &mut AuditReport,
) -> Vec<KnowledgeEdge> {
    let node_dates: HashMap<&str, Option<i64>> = nodes
        .iter()
        .map(|n| {
            (
                n.id.as_str(),
                n.occurred_on.as_deref().and_then(parse_iso_days),
            )
        })
        .collect();

    // 1. Drop self-loops, dangling endpoints, misdated `precedes`, and merge duplicate (from, to, kind)
    let mut deduped: BTreeMap<(String, String, String), KnowledgeEdge> = BTreeMap::new();
    for edge in raw_edges {
        if edge.from.is_empty() || edge.to.is_empty() || edge.from == edge.to {
            audit.loops_removed += 1;
            continue;
        }
        if !node_dates.contains_key(edge.from.as_str()) || !node_dates.contains_key(edge.to.as_str())
        {
            audit.dangling_removed += 1;
            continue;
        }
        if edge.kind == "precedes" {
            if let (Some(Some(d1)), Some(Some(d2))) = (
                node_dates.get(edge.from.as_str()),
                node_dates.get(edge.to.as_str()),
            ) {
                if d1 >= d2 {
                    audit.misdated_removed += 1;
                    continue;
                }
            }
        }
        let key = (edge.from.clone(), edge.to.clone(), edge.kind.clone());
        if let Some(existing) = deduped.get_mut(&key) {
            audit.duplicates_merged += 1;
            existing.weight = existing.weight.saturating_add(edge.weight.max(1));
            if confidence_rank(&edge.confidence) > confidence_rank(&existing.confidence) {
                existing.confidence = edge.confidence;
            }
            if existing.reason.is_empty() && !edge.reason.is_empty() {
                existing.reason = edge.reason;
            }
            let mut mset: BTreeSet<String> = existing.meetings.iter().cloned().collect();
            for m in edge.meetings {
                if mset.insert(m.clone()) {
                    existing.meetings.push(m);
                }
            }
        } else {
            deduped.insert(key, edge);
        }
    }

    // 2. Resolve antisymmetric mutual contradictions (A -> B and B -> A on same antisymmetric role)
    let keys: Vec<(String, String, String)> = deduped.keys().cloned().collect();
    let mut to_drop: HashSet<(String, String, String)> = HashSet::new();
    for key in &keys {
        if to_drop.contains(key) || !is_antisymmetric_role(&key.2) {
            continue;
        }
        let rev = (key.1.clone(), key.0.clone(), key.2.clone());
        if to_drop.contains(&rev) {
            continue;
        }
        if let (Some(fwd), Some(bwd)) = (deduped.get(key), deduped.get(&rev)) {
            audit.mutual_resolved += 1;
            let fwd_score = (
                confidence_rank(&fwd.confidence),
                fwd.weight,
                fwd.meetings.len(),
            );
            let bwd_score = (
                confidence_rank(&bwd.confidence),
                bwd.weight,
                bwd.meetings.len(),
            );
            if bwd_score > fwd_score {
                to_drop.insert(key.clone());
            } else {
                to_drop.insert(rev);
            }
        }
    }

    deduped
        .into_iter()
        .filter(|(k, _)| !to_drop.contains(k))
        .map(|(_, v)| v)
        .collect()
}

// ── Pillar 4: Arrow-Path Index, BFS Multi-Hop Join Paths & `note.py` Retrieval ───────────────

fn tokenize_query(text: &str) -> Vec<String> {
    let norm = normalize_name(text);
    let mut seen = HashSet::new();
    let mut tokens = Vec::new();
    for w in norm.split_whitespace() {
        if w.len() < 2 || STOPWORDS.contains(&w) {
            continue;
        }
        if seen.insert(w.to_string()) {
            tokens.push(w.to_string());
        }
    }
    tokens
}

fn build_path_rows(
    nodes: &[EntityNode],
    edges: &[KnowledgeEdge],
    semantic_edges: &[SemanticEdge],
) -> Vec<PathRow> {
    let by_id: HashMap<&str, &EntityNode> = nodes.iter().map(|n| (n.id.as_str(), n)).collect();
    let mut rows: Vec<PathRow> = Vec::with_capacity(edges.len() + semantic_edges.len());

    for e in edges {
        let (Some(src), Some(dst)) = (by_id.get(e.from.as_str()), by_id.get(e.to.as_str())) else {
            continue;
        };
        let src_desc = if src.description.is_empty() {
            format!("{} ({})", src.label, src.kind)
        } else {
            format!("{} ({}: {})", src.label, src.kind, src.description)
        };
        let dst_desc = if dst.description.is_empty() {
            format!("{} ({})", dst.label, dst.kind)
        } else {
            format!("{} ({}: {})", dst.label, dst.kind, dst.description)
        };
        let mut text = format!("{} --[{}]--> {}", src_desc, e.kind, dst_desc);
        if !e.reason.is_empty() {
            text.push_str(&format!(" ({})", e.reason));
        }
        let tokens: HashSet<String> = tokenize_query(&text).into_iter().collect();
        rows.push(PathRow {
            id: format!("{}|knowledge|{}|{}", e.from, e.kind, e.to),
            layer: "knowledge".to_string(),
            role: e.kind.clone(),
            source_id: e.from.clone(),
            target_id: e.to.clone(),
            text,
            tokens,
            source_files: e.meetings.clone(),
        });
    }

    for se in semantic_edges {
        let text = match se.role.as_str() {
            "supersedes" => format!(
                "{} [{}]: '{}' rather than '{}' ({})",
                se.subject_label, se.attribute_key, se.current_value, se.previous_value, se.reason
            ),
            "contradicts" => format!(
                "{} [{}]: '{}' but also '{}' ({})",
                se.subject_label, se.attribute_key, se.previous_value, se.current_value, se.reason
            ),
            _ => format!(
                "{} --[{}]--> {} ({})",
                se.previous_value, se.role, se.current_value, se.reason
            ),
        };
        let tokens: HashSet<String> = tokenize_query(&text).into_iter().collect();
        rows.push(PathRow {
            id: format!("{}|semantic|{}|{}", se.source_id, se.role, se.target_id),
            layer: "semantic".to_string(),
            role: se.role.clone(),
            source_id: se.subject_id.clone(),
            target_id: se.target_id.clone(),
            text,
            tokens,
            source_files: se.source_files.clone(),
        });
    }

    rows
}

fn find_join_path(
    adj: &HashMap<&str, Vec<(&str, &str, bool)>>,
    labels: &HashMap<&str, &str>,
    start: &str,
    goal: &str,
) -> Option<String> {
    if start == goal {
        return None;
    }
    let mut visited: HashSet<&str> = HashSet::new();
    let mut queue: VecDeque<(&str, Vec<(&str, &str, bool, &str)>)> = VecDeque::new();
    visited.insert(start);
    queue.push_back((start, Vec::new()));

    while let Some((cur, path)) = queue.pop_front() {
        if path.len() >= MAX_JOIN_HOPS {
            continue;
        }
        if let Some(neighbors) = adj.get(cur) {
            for &(next, role, forward) in neighbors {
                if !visited.insert(next) {
                    continue;
                }
                let mut next_path = path.clone();
                next_path.push((cur, role, forward, next));
                if next == goal {
                    let mut rendered = String::new();
                    for (idx, (u, r, fwd, v)) in next_path.iter().enumerate() {
                        if idx == 0 {
                            rendered.push_str(labels.get(u).copied().unwrap_or(u));
                        }
                        if *fwd {
                            rendered.push_str(&format!(
                                " --[{}]--> {}",
                                r,
                                labels.get(v).copied().unwrap_or(v)
                            ));
                        } else {
                            rendered.push_str(&format!(
                                " <--[{}]-- {}",
                                r,
                                labels.get(v).copied().unwrap_or(v)
                            ));
                        }
                    }
                    return Some(rendered);
                }
                queue.push_back((next, next_path));
            }
        }
    }
    None
}

pub fn compile_ontology(
    revision: u64,
    nodes: Vec<EntityNode>,
    mut edges: Vec<KnowledgeEdge>,
    mut readings: Vec<AttributeReading>,
    threshold: f64,
) -> CompiledOntology {
    let t0 = std::time::Instant::now();
    let mut audit = AuditReport::default();

    // 1. Conservative same-type entity canonicalization
    let (merged_nodes, merges, alias_to_canonical) =
        consolidate_entities(nodes, &mut edges, &mut readings, threshold);
    audit.merges_applied = merges.len();

    // 2. Deterministic zero-LLM semantic edge derivation (`supersedes`, `contradicts`, `precedes`)
    let (semantic_edges, rev_count, contra_count, prec_count) =
        derive_semantic_edges(&merged_nodes, &readings);
    audit.revisions_derived = rev_count;
    audit.contradictions_detected = contra_count;
    audit.precedes_derived = prec_count;

    // 3. Arithmetic structural graph audit (`audit_structure`)
    let clean_edges = audit_and_clean_edges(&merged_nodes, edges, &mut audit);

    // 4. Arrow-path index across both knowledge and semantic layers
    let paths = build_path_rows(&merged_nodes, &clean_edges, &semantic_edges);

    let compile_ms = t0.elapsed().as_secs_f64() * 1000.0;
    CompiledOntology {
        revision,
        nodes: merged_nodes,
        edges: clean_edges,
        semantic_edges,
        merges,
        alias_to_canonical,
        audit,
        paths,
        compile_ms,
    }
}

pub fn query_ontology(
    compiled: &CompiledOntology,
    query_text: &str,
    max_paths: usize,
) -> QueryResult {
    let t0 = std::time::Instant::now();
    let q_tokens = tokenize_query(query_text);
    let q_norm = format!(" {} ", normalize_name(query_text));
    let cap = if max_paths == 0 {
        MAX_QUERY_PATHS
    } else {
        max_paths.clamp(1, 64)
    };

    if q_tokens.is_empty() {
        return QueryResult {
            coverage: 0.0,
            matched_terms: Vec::new(),
            missing_terms: Vec::new(),
            matched_entities: Vec::new(),
            join_paths: Vec::new(),
            revisions: Vec::new(),
            contradictions: Vec::new(),
            timeline: Vec::new(),
            knowledge_paths: Vec::new(),
            note_block: String::new(),
            query_ms: t0.elapsed().as_secs_f64() * 1000.0,
        };
    }

    // 1. Match entities by exact normalized name, alias, or token overlap
    let mut matched_entity_ids: Vec<String> = Vec::new();
    let mut matched_entity_set: HashSet<&str> = HashSet::new();
    let mut covered_terms: HashSet<String> = HashSet::new();

    for node in &compiled.nodes {
        let mut names = vec![normalize_name(&node.label)];
        for a in &node.aliases {
            names.push(normalize_name(a));
        }
        let mut hit = false;
        for nm in &names {
            if nm.len() >= 3 && q_norm.contains(&format!(" {} ", nm)) {
                hit = true;
                for w in nm.split_whitespace() {
                    if q_tokens.iter().any(|qt| qt == w) {
                        covered_terms.insert(w.to_string());
                    }
                }
            }
        }
        if hit && matched_entity_set.insert(node.id.as_str()) {
            matched_entity_ids.push(node.id.clone());
        }
    }

    // 2. Score arrow-path rows (knowledge + semantic) against query tokens and matched entities
    let mut scored_paths: Vec<(f64, &PathRow)> = Vec::new();
    for row in &compiled.paths {
        let mut score = 0.0;
        for qt in &q_tokens {
            if row.tokens.contains(qt) {
                score += 2.0;
                covered_terms.insert(qt.clone());
            }
        }
        if matched_entity_set.contains(row.source_id.as_str()) {
            score += 3.5;
        }
        if matched_entity_set.contains(row.target_id.as_str()) {
            score += 3.0;
        }
        if row.layer == "semantic" && score > 0.0 {
            // Boost revisions & contradictions so current-vs-superseded facts always surface first
            score += match row.role.as_str() {
                "supersedes" => 2.5,
                "contradicts" => 2.0,
                _ => 0.5,
            };
        }
        if score > 0.0 {
            scored_paths.push((score, row));
        }
    }
    scored_paths.sort_by(|a, b| {
        b.0.partial_cmp(&a.0)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.1.id.cmp(&b.1.id))
    });

    // 3. Bucket results in NVIDIA `note.py` priority order:
    //    1) supersedes (revisions), 2) contradicts, 3) precedes (timeline), 4) knowledge paths
    let mut revisions: Vec<String> = Vec::new();
    let mut contradictions: Vec<String> = Vec::new();
    let mut timeline: Vec<String> = Vec::new();
    let mut knowledge_paths: Vec<String> = Vec::new();

    for (_, row) in scored_paths.into_iter().take(cap.saturating_mul(2)) {
        match (row.layer.as_str(), row.role.as_str()) {
            ("semantic", "supersedes") if revisions.len() < 4 => revisions.push(row.text.clone()),
            ("semantic", "contradicts") if contradictions.len() < 4 => {
                contradictions.push(row.text.clone())
            }
            ("semantic", "precedes") if timeline.len() < 4 => timeline.push(row.text.clone()),
            ("knowledge", _) if knowledge_paths.len() < cap => {
                knowledge_paths.push(row.text.clone())
            }
            _ => {}
        }
    }

    // 4. Multi-hop join discovery (`find_join_path`) between matched entities
    let mut join_paths: Vec<String> = Vec::new();
    if matched_entity_ids.len() >= 2 {
        let mut adj: HashMap<&str, Vec<(&str, &str, bool)>> = HashMap::new();
        for e in &compiled.edges {
            adj.entry(e.from.as_str())
                .or_default()
                .push((e.to.as_str(), e.kind.as_str(), true));
            adj.entry(e.to.as_str())
                .or_default()
                .push((e.from.as_str(), e.kind.as_str(), false));
        }
        let labels: HashMap<&str, &str> = compiled
            .nodes
            .iter()
            .map(|n| (n.id.as_str(), n.label.as_str()))
            .collect();

        'outer: for i in 0..matched_entity_ids.len().min(5) {
            for j in (i + 1)..matched_entity_ids.len().min(5) {
                if let Some(jp) = find_join_path(
                    &adj,
                    &labels,
                    &matched_entity_ids[i],
                    &matched_entity_ids[j],
                ) {
                    if !join_paths.contains(&jp) {
                        join_paths.push(jp);
                    }
                    if join_paths.len() >= 4 {
                        break 'outer;
                    }
                }
            }
        }
    }

    // 5. Answerability coverage (`check_answerable`)
    let mut matched_terms: Vec<String> = Vec::new();
    let mut missing_terms: Vec<String> = Vec::new();
    for qt in &q_tokens {
        if covered_terms.contains(qt) {
            matched_terms.push(qt.clone());
        } else {
            missing_terms.push(qt.clone());
        }
    }
    let coverage = if q_tokens.is_empty() {
        0.0
    } else {
        (matched_terms.len() as f64) / (q_tokens.len() as f64)
    };

    // 6. Render grounded context block following NVIDIA `note.py` priority headings
    let mut sections: Vec<String> = Vec::new();
    if !revisions.is_empty() {
        let mut s = String::from(
            "Revised values (the first value is current; the second was stated earlier and is superseded):\n",
        );
        for line in &revisions {
            s.push_str("- ");
            s.push_str(line);
            s.push('\n');
        }
        sections.push(s.trim_end().to_string());
    }
    if !contradictions.is_empty() {
        let mut s = String::from(
            "Unresolved contradictions (do not pick one silently; report both readings):\n",
        );
        for line in &contradictions {
            s.push_str("- ");
            s.push_str(line);
            s.push('\n');
        }
        sections.push(s.trim_end().to_string());
    }
    if !join_paths.is_empty() {
        let mut s = String::from("Connected ontology paths:\n");
        for line in &join_paths {
            s.push_str("- ");
            s.push_str(line);
            s.push('\n');
        }
        sections.push(s.trim_end().to_string());
    }
    if !timeline.is_empty() {
        let mut s = String::from("Event timeline (earlier first):\n");
        for line in &timeline {
            s.push_str("- ");
            s.push_str(line);
            s.push('\n');
        }
        sections.push(s.trim_end().to_string());
    }
    if !knowledge_paths.is_empty() {
        let mut s = String::from("Grounded relations (`subject --[relation]--> object`):\n");
        for line in knowledge_paths.iter().take(6) {
            s.push_str("- ");
            s.push_str(line);
            s.push('\n');
        }
        sections.push(s.trim_end().to_string());
    }

    let note_block = sections.join("\n\n");
    QueryResult {
        coverage,
        matched_terms,
        missing_terms,
        matched_entities: matched_entity_ids,
        join_paths,
        revisions,
        contradictions,
        timeline,
        knowledge_paths,
        note_block,
        query_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

// ── Pillar 5: Apache Ossie-Aligned Portable YAML Export ──────────────────────────────────────

fn yaml_quote(s: &str) -> String {
    let clean = s.replace('\r', " ").replace('\n', " ");
    let escaped = clean.replace('\\', "\\\\").replace('"', "\\\"");
    format!("\"{}\"", escaped)
}

pub fn export_ossie_yaml(compiled: &CompiledOntology) -> String {
    let mut out = String::with_capacity(4096);
    out.push_str("ossie_version: \"1.0\"\n");
    out.push_str("model: \"mantu-intelligence-ontology\"\n");
    out.push_str(&format!("revision: {}\n", compiled.revision));
    out.push_str("audit:\n");
    out.push_str(&format!("  merges_applied: {}\n", compiled.audit.merges_applied));
    out.push_str(&format!("  revisions_derived: {}\n", compiled.audit.revisions_derived));
    out.push_str(&format!(
        "  contradictions_detected: {}\n",
        compiled.audit.contradictions_detected
    ));
    out.push_str(&format!("  precedes_derived: {}\n", compiled.audit.precedes_derived));
    out.push_str(&format!("  loops_removed: {}\n", compiled.audit.loops_removed));
    out.push_str(&format!("  mutual_resolved: {}\n", compiled.audit.mutual_resolved));
    out.push_str(&format!("  duplicates_merged: {}\n", compiled.audit.duplicates_merged));
    out.push_str("concepts:\n");
    for n in &compiled.nodes {
        out.push_str(&format!("  - id: {}\n", yaml_quote(&n.id)));
        out.push_str(&format!("    kind: {}\n", yaml_quote(&n.kind)));
        out.push_str(&format!("    label: {}\n", yaml_quote(&n.label)));
        out.push_str(&format!("    certified: {}\n", n.certified));
        if !n.aliases.is_empty() {
            out.push_str("    synonyms:\n");
            for a in &n.aliases {
                out.push_str(&format!("      - {}\n", yaml_quote(a)));
            }
        }
    }
    out.push_str("relationships:\n");
    for e in &compiled.edges {
        out.push_str(&format!("  - from: {}\n", yaml_quote(&e.from)));
        out.push_str(&format!("    to: {}\n", yaml_quote(&e.to)));
        out.push_str(&format!("    role: {}\n", yaml_quote(&e.kind)));
        out.push_str(&format!("    confidence: {}\n", yaml_quote(&e.confidence)));
        out.push_str(&format!("    weight: {}\n", e.weight));
    }
    if !compiled.semantic_edges.is_empty() {
        out.push_str("semantic_edges:\n");
        for se in &compiled.semantic_edges {
            out.push_str(&format!("  - role: {}\n", yaml_quote(&se.role)));
            out.push_str(&format!("    subject: {}\n", yaml_quote(&se.subject_id)));
            out.push_str(&format!("    attribute: {}\n", yaml_quote(&se.attribute_key)));
            out.push_str(&format!("    current: {}\n", yaml_quote(&se.current_value)));
            out.push_str(&format!("    previous: {}\n", yaml_quote(&se.previous_value)));
            out.push_str(&format!("    reason: {}\n", yaml_quote(&se.reason)));
        }
    }
    out
}

// ── JSON Codec helpers ───────────────────────────────────────────────────────────────────────

pub fn parse_compile_input(
    root: &Json,
) -> (u64, Vec<EntityNode>, Vec<KnowledgeEdge>, Vec<AttributeReading>, f64) {
    let revision = root
        .get("revision")
        .and_then(|v| v.as_f64())
        .map(|n| if n >= 0.0 { n as u64 } else { 0 })
        .unwrap_or(0);
    let threshold = root
        .get("threshold")
        .and_then(|v| v.as_f64())
        .filter(|&v| v > 0.0 && v <= 1.0)
        .unwrap_or(DEFAULT_CONSOLIDATE_THRESHOLD);

    let nodes = root
        .get("nodes")
        .and_then(|v| v.as_arr())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    let id = item.get_str("id");
                    if id.is_empty() {
                        return None;
                    }
                    let label = item.get_str("label");
                    Some(EntityNode {
                        id: id.clone(),
                        kind: item.get_str("kind"),
                        label: if label.is_empty() { id } else { label },
                        aliases: item.get_str_list("aliases"),
                        description: item.get_str("description"),
                        certified: item
                            .get("certified")
                            .and_then(|v| v.as_bool())
                            .unwrap_or(false),
                        occurred_on: item.get_opt_str("occurredOn"),
                        meetings: item.get_str_list("meetings"),
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    let edges = root
        .get("edges")
        .and_then(|v| v.as_arr())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    let from = item.get_str("from");
                    let to = item.get_str("to");
                    let kind = item.get_str("kind");
                    if from.is_empty() || to.is_empty() || kind.is_empty() {
                        return None;
                    }
                    let conf = item.get_str("confidence");
                    Some(KnowledgeEdge {
                        from,
                        to,
                        kind,
                        confidence: if conf.is_empty() {
                            "EXTRACTED".to_string()
                        } else {
                            conf
                        },
                        weight: item.get_usize("weight", 1).max(1),
                        meetings: item.get_str_list("meetings"),
                        reason: item.get_str("reason"),
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    let readings = root
        .get("readings")
        .and_then(|v| v.as_arr())
        .map(|arr| {
            arr.iter()
                .enumerate()
                .filter_map(|(idx, item)| {
                    let subject_id = item.get_str("subjectId");
                    let attribute_key = item.get_str("attributeKey");
                    let value = item.get_str("value");
                    if subject_id.is_empty() || attribute_key.is_empty() || value.is_empty() {
                        return None;
                    }
                    let id = item.get_str("id");
                    let subject_label = item.get_str("subjectLabel");
                    Some(AttributeReading {
                        id: if id.is_empty() {
                            format!("r-{}-{}", subject_id, idx)
                        } else {
                            id
                        },
                        subject_id: subject_id.clone(),
                        subject_label: if subject_label.is_empty() {
                            subject_id
                        } else {
                            subject_label
                        },
                        attribute_key,
                        value,
                        date: item.get_str("date"),
                        order_index: item.get_usize("orderIndex", idx),
                        source_file: item.get_str("sourceFile"),
                        quote: item.get_str("quote"),
                        unrealised: item
                            .get("unrealised")
                            .and_then(|v| v.as_bool())
                            .unwrap_or(false),
                        certified: item
                            .get("certified")
                            .and_then(|v| v.as_bool())
                            .unwrap_or(false),
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    (revision, nodes, edges, readings, threshold)
}

pub fn compiled_to_json(c: &CompiledOntology) -> Json {
    let mut root = BTreeMap::new();
    root.insert("ok".into(), Json::Bool(true));
    root.insert("engine".into(), Json::Str("rust-ontology-engine".into()));
    root.insert("revision".into(), Json::Num(c.revision as f64));
    root.insert("compileMs".into(), Json::Num((c.compile_ms * 100.0).round() / 100.0));

    let nodes_arr = c
        .nodes
        .iter()
        .map(|n| {
            let mut m = BTreeMap::new();
            m.insert("id".into(), Json::Str(n.id.clone()));
            m.insert("kind".into(), Json::Str(n.kind.clone()));
            m.insert("label".into(), Json::Str(n.label.clone()));
            m.insert(
                "aliases".into(),
                Json::Arr(n.aliases.iter().cloned().map(Json::Str).collect()),
            );
            m.insert("description".into(), Json::Str(n.description.clone()));
            m.insert("certified".into(), Json::Bool(n.certified));
            if let Some(ref d) = n.occurred_on {
                m.insert("occurredOn".into(), Json::Str(d.clone()));
            }
            m.insert(
                "meetings".into(),
                Json::Arr(n.meetings.iter().cloned().map(Json::Str).collect()),
            );
            Json::Obj(m)
        })
        .collect();
    root.insert("nodes".into(), Json::Arr(nodes_arr));

    let edges_arr = c
        .edges
        .iter()
        .map(|e| {
            let mut m = BTreeMap::new();
            m.insert("from".into(), Json::Str(e.from.clone()));
            m.insert("to".into(), Json::Str(e.to.clone()));
            m.insert("kind".into(), Json::Str(e.kind.clone()));
            m.insert("confidence".into(), Json::Str(e.confidence.clone()));
            m.insert("weight".into(), Json::Num(e.weight as f64));
            m.insert(
                "meetings".into(),
                Json::Arr(e.meetings.iter().cloned().map(Json::Str).collect()),
            );
            if !e.reason.is_empty() {
                m.insert("reason".into(), Json::Str(e.reason.clone()));
            }
            Json::Obj(m)
        })
        .collect();
    root.insert("edges".into(), Json::Arr(edges_arr));

    let sem_arr = c
        .semantic_edges
        .iter()
        .map(|se| {
            let mut m = BTreeMap::new();
            m.insert("sourceId".into(), Json::Str(se.source_id.clone()));
            m.insert("targetId".into(), Json::Str(se.target_id.clone()));
            m.insert("role".into(), Json::Str(se.role.clone()));
            m.insert("subjectId".into(), Json::Str(se.subject_id.clone()));
            m.insert("subjectLabel".into(), Json::Str(se.subject_label.clone()));
            m.insert("attributeKey".into(), Json::Str(se.attribute_key.clone()));
            m.insert("currentValue".into(), Json::Str(se.current_value.clone()));
            m.insert("previousValue".into(), Json::Str(se.previous_value.clone()));
            m.insert("reason".into(), Json::Str(se.reason.clone()));
            m.insert(
                "sourceFiles".into(),
                Json::Arr(se.source_files.iter().cloned().map(Json::Str).collect()),
            );
            Json::Obj(m)
        })
        .collect();
    root.insert("semanticEdges".into(), Json::Arr(sem_arr));

    let merges_arr = c
        .merges
        .iter()
        .map(|mr| {
            let mut m = BTreeMap::new();
            m.insert("kind".into(), Json::Str(mr.kind.clone()));
            m.insert("canonicalId".into(), Json::Str(mr.canonical_id.clone()));
            m.insert("canonicalLabel".into(), Json::Str(mr.canonical_label.clone()));
            m.insert(
                "duplicateIds".into(),
                Json::Arr(mr.duplicate_ids.iter().cloned().map(Json::Str).collect()),
            );
            m.insert(
                "similarity".into(),
                Json::Num((mr.similarity * 1000.0).round() / 1000.0),
            );
            Json::Obj(m)
        })
        .collect();
    root.insert("merges".into(), Json::Arr(merges_arr));

    let remap_obj = c
        .alias_to_canonical
        .iter()
        .map(|(k, v)| (k.clone(), Json::Str(v.clone())))
        .collect();
    root.insert("aliasToCanonical".into(), Json::Obj(remap_obj));

    let mut audit_obj = BTreeMap::new();
    audit_obj.insert("loopsRemoved".into(), Json::Num(c.audit.loops_removed as f64));
    audit_obj.insert(
        "mutualResolved".into(),
        Json::Num(c.audit.mutual_resolved as f64),
    );
    audit_obj.insert(
        "misdatedRemoved".into(),
        Json::Num(c.audit.misdated_removed as f64),
    );
    audit_obj.insert(
        "duplicatesMerged".into(),
        Json::Num(c.audit.duplicates_merged as f64),
    );
    audit_obj.insert(
        "danglingRemoved".into(),
        Json::Num(c.audit.dangling_removed as f64),
    );
    audit_obj.insert("mergesApplied".into(), Json::Num(c.audit.merges_applied as f64));
    audit_obj.insert(
        "revisionsDerived".into(),
        Json::Num(c.audit.revisions_derived as f64),
    );
    audit_obj.insert(
        "contradictionsDetected".into(),
        Json::Num(c.audit.contradictions_detected as f64),
    );
    audit_obj.insert(
        "precedesDerived".into(),
        Json::Num(c.audit.precedes_derived as f64),
    );
    root.insert("audit".into(), Json::Obj(audit_obj));
    root.insert("pathCount".into(), Json::Num(c.paths.len() as f64));

    Json::Obj(root)
}

pub fn query_to_json(q: &QueryResult) -> Json {
    let mut root = BTreeMap::new();
    root.insert("ok".into(), Json::Bool(true));
    root.insert("engine".into(), Json::Str("rust-ontology-engine".into()));
    root.insert(
        "coverage".into(),
        Json::Num((q.coverage * 1000.0).round() / 1000.0),
    );
    root.insert(
        "matchedTerms".into(),
        Json::Arr(q.matched_terms.iter().cloned().map(Json::Str).collect()),
    );
    root.insert(
        "missingTerms".into(),
        Json::Arr(q.missing_terms.iter().cloned().map(Json::Str).collect()),
    );
    root.insert(
        "matchedEntities".into(),
        Json::Arr(q.matched_entities.iter().cloned().map(Json::Str).collect()),
    );
    root.insert(
        "joinPaths".into(),
        Json::Arr(q.join_paths.iter().cloned().map(Json::Str).collect()),
    );
    root.insert(
        "revisions".into(),
        Json::Arr(q.revisions.iter().cloned().map(Json::Str).collect()),
    );
    root.insert(
        "contradictions".into(),
        Json::Arr(q.contradictions.iter().cloned().map(Json::Str).collect()),
    );
    root.insert(
        "timeline".into(),
        Json::Arr(q.timeline.iter().cloned().map(Json::Str).collect()),
    );
    root.insert(
        "knowledgePaths".into(),
        Json::Arr(q.knowledge_paths.iter().cloned().map(Json::Str).collect()),
    );
    root.insert("noteBlock".into(), Json::Str(q.note_block.clone()));
    root.insert(
        "queryMs".into(),
        Json::Num((q.query_ms * 100.0).round() / 100.0),
    );
    Json::Obj(root)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn node(id: &str, kind: &str, label: &str) -> EntityNode {
        EntityNode {
            id: id.into(),
            kind: kind.into(),
            label: label.into(),
            aliases: Vec::new(),
            description: String::new(),
            certified: false,
            occurred_on: None,
            meetings: Vec::new(),
        }
    }

    #[test]
    fn consolidates_same_type_corporate_and_multiword_aliases_only() {
        let nodes = vec![
            node("acc-stripe", "account", "Stripe Payments Inc"),
            node("acc-stripe-2", "account", "Stripe Payments"),
            node("person-stripe", "person", "Stripe Payments"), // different kind: MUST NOT merge!
            node("acc-cache", "account", "Cache"),
            node("acc-cache-2", "account", "Cache Invalidation Strategy"), // 1-word containment: MUST NOT merge!
        ];
        let edges = vec![
            KnowledgeEdge {
                from: "person-stripe".into(),
                to: "acc-stripe-2".into(),
                kind: "works_at".into(),
                confidence: "EXTRACTED".into(),
                weight: 1,
                meetings: vec!["m1.md".into()],
                reason: String::new(),
            },
        ];
        let compiled = compile_ontology(1, nodes, edges, Vec::new(), DEFAULT_CONSOLIDATE_THRESHOLD);
        assert_eq!(compiled.merges.len(), 1);
        assert_eq!(compiled.nodes.len(), 4);
        assert!(compiled.nodes.iter().any(|n| n.id == "person-stripe"));
        assert!(compiled.nodes.iter().any(|n| n.id == "acc-cache"));
        assert!(compiled.nodes.iter().any(|n| n.id == "acc-cache-2"));
        // Edge re-pointed cleanly to surviving canonical account
        assert_eq!(compiled.edges.len(), 1);
        assert_eq!(compiled.edges[0].to, compiled.merges[0].canonical_id);
    }

    #[test]
    fn derives_supersedes_contradicts_and_precedes_deterministically() {
        let mut m1 = node("mtg-1", "meeting", "Kickoff Call");
        m1.occurred_on = Some("2026-10-01".into());
        let mut m2 = node("mtg-2", "meeting", "Pricing Review");
        m2.occurred_on = Some("2026-10-15".into());
        let deal = node("deal-acme", "deal", "Acme Renewal");

        let readings = vec![
            AttributeReading {
                id: "r1".into(),
                subject_id: "deal-acme".into(),
                subject_label: "Acme Renewal".into(),
                attribute_key: "amount".into(),
                value: "120000 EUR".into(),
                date: "2026-10-01".into(),
                order_index: 1,
                source_file: "m1.md".into(),
                quote: "120k".into(),
                unrealised: false,
                certified: false,
            },
            AttributeReading {
                id: "r2".into(),
                subject_id: "deal-acme".into(),
                subject_label: "Acme Renewal".into(),
                attribute_key: "amount".into(),
                value: "180000 EUR".into(),
                date: "2026-10-15".into(),
                order_index: 2,
                source_file: "m2.md".into(),
                quote: "180k".into(),
                unrealised: false,
                certified: true,
            },
            // Same-meeting contradiction on stage
            AttributeReading {
                id: "r3".into(),
                subject_id: "deal-acme".into(),
                subject_label: "Acme Renewal".into(),
                attribute_key: "stage".into(),
                value: "discovery".into(),
                date: "2026-10-15".into(),
                order_index: 2,
                source_file: "m2.md".into(),
                quote: "".into(),
                unrealised: false,
                certified: false,
            },
            AttributeReading {
                id: "r4".into(),
                subject_id: "deal-acme".into(),
                subject_label: "Acme Renewal".into(),
                attribute_key: "stage".into(),
                value: "negotiation".into(),
                date: "2026-10-15".into(),
                order_index: 2,
                source_file: "m2.md".into(),
                quote: "".into(),
                unrealised: false,
                certified: false,
            },
            // Target/unrealised reading MUST NOT enter supersedes chain
            AttributeReading {
                id: "r5".into(),
                subject_id: "deal-acme".into(),
                subject_label: "Acme Renewal".into(),
                attribute_key: "amount".into(),
                value: "250000 EUR".into(),
                date: "2026-10-20".into(),
                order_index: 3,
                source_file: "m3.md".into(),
                quote: "stretch goal".into(),
                unrealised: true,
                certified: false,
            },
        ];

        let compiled = compile_ontology(
            2,
            vec![m1, m2, deal],
            Vec::new(),
            readings,
            DEFAULT_CONSOLIDATE_THRESHOLD,
        );
        assert_eq!(compiled.audit.revisions_derived, 1);
        assert_eq!(compiled.audit.contradictions_detected, 1);
        assert_eq!(compiled.audit.precedes_derived, 1);

        let sup = compiled
            .semantic_edges
            .iter()
            .find(|e| e.role == "supersedes")
            .unwrap();
        assert_eq!(sup.current_value, "180000 EUR");
        assert_eq!(sup.previous_value, "120000 EUR");

        let prec = compiled
            .semantic_edges
            .iter()
            .find(|e| e.role == "precedes")
            .unwrap();
        assert!(prec.reason.contains("14 day(s) before"));
    }

    #[test]
    fn audits_loops_mutual_antisymmetric_and_finds_multihop_join_paths() {
        let nodes = vec![
            node("p-claire", "person", "Claire Dupont"),
            node("a-acme", "account", "Acme Corp"),
            node("d-cloud", "deal", "Cloud Migration"),
        ];
        let edges = vec![
            KnowledgeEdge {
                from: "p-claire".into(),
                to: "p-claire".into(), // self-loop -> removed
                kind: "works_at".into(),
                confidence: "EXTRACTED".into(),
                weight: 1,
                meetings: Vec::new(),
                reason: String::new(),
            },
            KnowledgeEdge {
                from: "p-claire".into(),
                to: "a-acme".into(),
                kind: "works_at".into(),
                confidence: "EXTRACTED".into(),
                weight: 3,
                meetings: vec!["m1.md".into()],
                reason: String::new(),
            },
            KnowledgeEdge {
                from: "a-acme".into(),
                to: "p-claire".into(), // impossible reverse of antisymmetric works_at -> removed
                kind: "works_at".into(),
                confidence: "AMBIGUOUS".into(),
                weight: 1,
                meetings: Vec::new(),
                reason: String::new(),
            },
            KnowledgeEdge {
                from: "a-acme".into(),
                to: "d-cloud".into(),
                kind: "has_deal".into(),
                confidence: "EXTRACTED".into(),
                weight: 2,
                meetings: vec!["m1.md".into()],
                reason: String::new(),
            },
        ];

        let compiled = compile_ontology(3, nodes, edges, Vec::new(), DEFAULT_CONSOLIDATE_THRESHOLD);
        assert_eq!(compiled.audit.loops_removed, 1);
        assert_eq!(compiled.audit.mutual_resolved, 1);
        assert_eq!(compiled.edges.len(), 2);

        let q = query_ontology(&compiled, "How is Claire Dupont connected to Cloud Migration?", 8);
        assert!(q.coverage > 0.5);
        assert_eq!(q.join_paths.len(), 1);
        assert!(q.join_paths[0].contains("Claire Dupont --[works_at]--> Acme Corp --[has_deal]--> Cloud Migration"));
        assert!(q.note_block.contains("Connected ontology paths:"));
    }

    #[test]
    fn hardening_utf8_dates_reverse_hops_overflow_and_deep_json() {
        // 1. UTF-8 multi-byte byte boundary inside ISO date must never panic
        assert_eq!(parse_iso_days("2026-10-0é"), None);
        assert_eq!(parse_iso_days("2026-02-31"), None);
        assert_eq!(parse_iso_days("2024-02-29").is_some(), true);
        assert_eq!(parse_iso_days("2025-02-29"), None);

        // 2. Reverse BFS hop must render `<--[role]--` instead of inverting direction
        let nodes = vec![
            node("p-alice", "person", "Alice Martin"),
            node("p-bob", "person", "Bob Chen"),
            node("a-acme", "account", "Acme Corp"),
        ];
        let edges = vec![
            KnowledgeEdge {
                from: "p-alice".into(),
                to: "a-acme".into(),
                kind: "works-at".into(),
                confidence: "EXTRACTED".into(),
                weight: 1,
                meetings: Vec::new(),
                reason: String::new(),
            },
            KnowledgeEdge {
                from: "p-bob".into(),
                to: "a-acme".into(),
                kind: "works-at".into(),
                confidence: "EXTRACTED".into(),
                weight: 1,
                meetings: Vec::new(),
                reason: String::new(),
            },
        ];
        let compiled = compile_ontology(4, nodes, edges, Vec::new(), DEFAULT_CONSOLIDATE_THRESHOLD);
        let q = query_ontology(&compiled, "Alice Martin and Bob Chen", usize::MAX);
        assert_eq!(q.join_paths.len(), 1);
        assert!(
            q.join_paths[0].contains("--[works-at]--> Acme Corp <--[works-at]--"),
            "expected accurate reverse arrow in join path, got: {}",
            q.join_paths[0]
        );

        // 3. Deeply nested JSON (> 64) must fail cleanly without stack overflow
        let deep = format!("{}{}", "[".repeat(80), "]".repeat(80));
        assert!(crate::json::parse_json(&deep).is_err());
    }
}
