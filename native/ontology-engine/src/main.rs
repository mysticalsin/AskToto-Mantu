//! Mantu Intelligence Native Rust Auto-Ontology Engine (`ontology-engine`).
//!
//! Modes:
//! - `--serve`: Persistent NDJSON stdio daemon. Keeps compiled ontology snapshots in RAM
//!   keyed by explicit `partitionKey` (G19 multi-owner isolation) for sub-millisecond `< 0.5 ms` queries.
//!   Bounded line reader (16 MiB cap), UTF-8 error recovery, FIFO/LRU single-entry eviction.
//! - `--op <compile|query|export_yaml> [--input <file>]`: One-shot CLI mode (reads file or stdin).

mod hindsight;
mod json;
mod ontology;

use hindsight::{
    build_hindsight_bank, mental_models_to_json, recall_hindsight, recall_to_json,
    retain_memory_unit, HindsightBank, MemoryNetwork,
};
use json::{parse_json, to_json_string, Json};
use ontology::{
    compile_ontology, compiled_to_json, export_ossie_yaml, parse_compile_input, query_ontology,
    query_to_json, CompiledOntology,
};
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::env;
use std::fs;
use std::io::{self, BufRead, Read, Write};

const MAX_PARTITIONS_IN_RAM: usize = 8;
const MAX_LINE_BYTES: usize = 16 * 1024 * 1024; // 16 MiB cap against hostile OOM lines

struct PartitionEntry {
    ontology: CompiledOntology,
    hindsight: HindsightBank,
}

struct PartitionStore {
    map: HashMap<String, PartitionEntry>,
    order: VecDeque<String>,
}

impl PartitionStore {
    fn new() -> Self {
        Self {
            map: HashMap::new(),
            order: VecDeque::new(),
        }
    }

    fn insert(&mut self, key: String, entry: PartitionEntry) {
        if self.map.contains_key(&key) {
            self.order.retain(|k| k != &key);
        } else if self.map.len() >= MAX_PARTITIONS_IN_RAM {
            if let Some(oldest) = self.order.pop_front() {
                self.map.remove(&oldest);
            }
        }
        self.order.push_back(key.clone());
        self.map.insert(key, entry);
    }

    fn get(&self, key: &str) -> Option<&PartitionEntry> {
        self.map.get(key)
    }

    fn get_mut(&mut self, key: &str) -> Option<&mut PartitionEntry> {
        self.map.get_mut(key)
    }

    fn remove(&mut self, key: &str) {
        self.map.remove(key);
        self.order.retain(|k| k != key);
    }

    fn clear(&mut self) {
        self.map.clear();
        self.order.clear();
    }

    fn len(&self) -> usize {
        self.map.len()
    }
}

fn compile_partition_entry(payload: &Json) -> PartitionEntry {
    let (revision, nodes, edges, readings, threshold) = parse_compile_input(payload);
    let ontology = compile_ontology(revision, nodes, edges, readings.clone(), threshold);
    let hindsight = build_hindsight_bank(&ontology, &readings);
    PartitionEntry { ontology, hindsight }
}

fn error_json(id: Option<&Json>, msg: &str) -> String {
    let mut m = BTreeMap::new();
    if let Some(req_id) = id {
        m.insert("id".into(), req_id.clone());
    }
    m.insert("ok".into(), Json::Bool(false));
    m.insert("error".into(), Json::Str(msg.to_string()));
    to_json_string(&Json::Obj(m))
}

fn attach_id(mut val: Json, id: Option<&Json>) -> String {
    if let (Some(req_id), Json::Obj(ref mut map)) = (id, &mut val) {
        map.insert("id".into(), req_id.clone());
    }
    to_json_string(&val)
}

fn handle_request(req: &Json, store: &mut PartitionStore) -> String {
    let id = req.get("id");
    let op = req.get_str("op");
    let partition = req.get_str("partitionKey");

    match op.as_str() {
        "ping" => {
            let mut m = BTreeMap::new();
            m.insert("ok".into(), Json::Bool(true));
            m.insert("engine".into(), Json::Str("rust-ontology-engine".into()));
            m.insert("partitions".into(), Json::Num(store.len() as f64));
            attach_id(Json::Obj(m), id)
        }
        "evict" => {
            if partition == "*" || partition.is_empty() {
                store.clear();
            } else {
                store.remove(&partition);
            }
            let mut m = BTreeMap::new();
            m.insert("ok".into(), Json::Bool(true));
            attach_id(Json::Obj(m), id)
        }
        "compile" => {
            if partition.is_empty() {
                return error_json(id, "partitionKey is required");
            }
            let payload = req.get("payload").unwrap_or(req);
            let entry = compile_partition_entry(payload);
            let mut resp = compiled_to_json(&entry.ontology);
            if let Json::Obj(ref mut map) = resp {
                map.insert("hindsightUnits".into(), Json::Num(entry.hindsight.units.len() as f64));
                map.insert("hindsightBuildMs".into(), Json::Num(entry.hindsight.build_ms));
                map.insert("causalLinks".into(), Json::Num(entry.hindsight.causal_links.len() as f64));
            }
            store.insert(partition, entry);
            attach_id(resp, id)
        }
        "query" => {
            if partition.is_empty() {
                return error_json(id, "partitionKey is required");
            }
            let query_text = req.get_str("query");
            let max_paths = req.get_usize("maxPaths", 12);
            if let Some(entry) = store.get(&partition) {
                let res = query_ontology(&entry.ontology, &query_text, max_paths);
                attach_id(query_to_json(&res), id)
            } else if let Some(payload) = req.get("payload") {
                let entry = compile_partition_entry(payload);
                let res = query_ontology(&entry.ontology, &query_text, max_paths);
                store.insert(partition, entry);
                attach_id(query_to_json(&res), id)
            } else {
                error_json(id, "ontology partition not compiled yet")
            }
        }
        "hindsight_recall" => {
            if partition.is_empty() {
                return error_json(id, "partitionKey is required");
            }
            let query_text = req.get_str("query");
            let max_results = req.get_usize("maxResults", 10);
            let ref_date = req.get_str("referenceDate");
            let ref_opt = if ref_date.is_empty() { None } else { Some(ref_date.as_str()) };
            if let Some(entry) = store.get(&partition) {
                let res = recall_hindsight(&entry.hindsight, &entry.ontology, &query_text, max_results, ref_opt);
                attach_id(recall_to_json(&res), id)
            } else if let Some(payload) = req.get("payload") {
                let entry = compile_partition_entry(payload);
                let res = recall_hindsight(&entry.hindsight, &entry.ontology, &query_text, max_results, ref_opt);
                store.insert(partition, entry);
                attach_id(recall_to_json(&res), id)
            } else {
                error_json(id, "hindsight partition not compiled yet")
            }
        }
        "hindsight_mental_models" => {
            if partition.is_empty() {
                return error_json(id, "partitionKey is required");
            }
            let limit = req.get_usize("limit", 12);
            if let Some(entry) = store.get(&partition) {
                attach_id(mental_models_to_json(&entry.hindsight, limit), id)
            } else if let Some(payload) = req.get("payload") {
                let entry = compile_partition_entry(payload);
                let resp = mental_models_to_json(&entry.hindsight, limit);
                store.insert(partition, entry);
                attach_id(resp, id)
            } else {
                error_json(id, "hindsight partition not compiled yet")
            }
        }
        "hindsight_retain" => {
            if partition.is_empty() {
                return error_json(id, "partitionKey is required");
            }
            let text = req.get_str("text");
            if text.trim().is_empty() {
                return error_json(id, "text is required");
            }
            let net_str = req.get_str("network");
            let network = match net_str.as_str() {
                "experience" => MemoryNetwork::Experience,
                "observation" => MemoryNetwork::Observation,
                "mental_model" => MemoryNetwork::MentalModel,
                _ => MemoryNetwork::World,
            };
            let subject_id = req.get_str("subjectId");
            let subject_label = req.get_str("subjectLabel");
            let attribute_key = req.get_str("attributeKey");
            let date_str = req.get_str("date");
            let source_file = req.get_str("sourceFile");
            if let Some(entry) = store.get_mut(&partition) {
                let idx = retain_memory_unit(
                    &mut entry.hindsight,
                    network,
                    if subject_id.is_empty() { "general".into() } else { subject_id },
                    if subject_label.is_empty() { "General".into() } else { subject_label },
                    if attribute_key.is_empty() { "note".into() } else { attribute_key },
                    text,
                    date_str,
                    source_file,
                );
                let mut m = BTreeMap::new();
                m.insert("ok".into(), Json::Bool(true));
                m.insert("engine".into(), Json::Str("rust-hindsight-engine".into()));
                m.insert("unitIndex".into(), Json::Num(idx as f64));
                m.insert("totalUnits".into(), Json::Num(entry.hindsight.units.len() as f64));
                attach_id(Json::Obj(m), id)
            } else {
                error_json(id, "hindsight partition not compiled yet")
            }
        }
        "export_yaml" => {
            if partition.is_empty() {
                return error_json(id, "partitionKey is required");
            }
            if let Some(entry) = store.get(&partition) {
                let yaml = export_ossie_yaml(&entry.ontology);
                let mut m = BTreeMap::new();
                m.insert("ok".into(), Json::Bool(true));
                m.insert("engine".into(), Json::Str("rust-ontology-engine".into()));
                m.insert("yaml".into(), Json::Str(yaml));
                attach_id(Json::Obj(m), id)
            } else if let Some(payload) = req.get("payload") {
                let entry = compile_partition_entry(payload);
                let yaml = export_ossie_yaml(&entry.ontology);
                store.insert(partition, entry);
                let mut m = BTreeMap::new();
                m.insert("ok".into(), Json::Bool(true));
                m.insert("engine".into(), Json::Str("rust-ontology-engine".into()));
                m.insert("yaml".into(), Json::Str(yaml));
                attach_id(Json::Obj(m), id)
            } else {
                error_json(id, "ontology partition not compiled yet")
            }
        }
        other => error_json(id, &format!("unknown op: {}", other)),
    }
}

fn read_bounded_line<R: BufRead>(reader: &mut R, buf: &mut Vec<u8>) -> io::Result<Option<bool>> {
    buf.clear();
    let mut oversized = false;
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            return Ok(if buf.is_empty() && !oversized {
                None
            } else {
                Some(oversized)
            });
        }
        if let Some(nl_pos) = available.iter().position(|&b| b == b'\n') {
            if !oversized && buf.len() + nl_pos <= MAX_LINE_BYTES {
                buf.extend_from_slice(&available[..nl_pos]);
            } else {
                oversized = true;
            }
            reader.consume(nl_pos + 1);
            return Ok(Some(oversized));
        }
        let n = available.len();
        if !oversized && buf.len() + n <= MAX_LINE_BYTES {
            buf.extend_from_slice(available);
        } else {
            oversized = true;
            buf.clear();
        }
        reader.consume(n);
    }
}

fn run_serve() -> io::Result<()> {
    let stdin = io::stdin();
    let mut reader = io::BufReader::with_capacity(64 * 1024, stdin.lock());
    let stdout = io::stdout();
    let mut out = io::BufWriter::with_capacity(64 * 1024, stdout.lock());
    let mut store = PartitionStore::new();
    let mut raw_buf: Vec<u8> = Vec::with_capacity(4096);

    while let Some(oversized) = read_bounded_line(&mut reader, &mut raw_buf)? {
        if oversized {
            let resp = error_json(None, "request line exceeds 16 MiB cap");
            out.write_all(resp.as_bytes())?;
            out.write_all(b"\n")?;
            out.flush()?;
            continue;
        }
        let line = match std::str::from_utf8(&raw_buf) {
            Ok(s) => s.trim(),
            Err(_) => {
                let resp = error_json(None, "invalid utf-8 in request line");
                out.write_all(resp.as_bytes())?;
                out.write_all(b"\n")?;
                out.flush()?;
                continue;
            }
        };
        if line.is_empty() {
            continue;
        }
        let response = match parse_json(line) {
            Ok(req) => handle_request(&req, &mut store),
            Err(err) => error_json(None, &format!("invalid json: {}", err)),
        };
        out.write_all(response.as_bytes())?;
        out.write_all(b"\n")?;
        out.flush()?;
    }
    Ok(())
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.iter().any(|a| a == "--serve") {
        if let Err(e) = run_serve() {
            eprintln!("ontology-engine serve error: {}", e);
            std::process::exit(1);
        }
        return;
    }

    let mut input_path: Option<String> = None;
    let mut op_override: Option<String> = None;
    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--input" if i + 1 < args.len() => {
                input_path = Some(args[i + 1].clone());
                i += 2;
            }
            "--op" if i + 1 < args.len() => {
                op_override = Some(args[i + 1].clone());
                i += 2;
            }
            _ => {
                i += 1;
            }
        }
    }

    let raw = match input_path {
        Some(path) => match fs::read_to_string(&path) {
            Ok(s) => s,
            Err(e) => {
                println!("{}", error_json(None, &format!("read input failed: {}", e)));
                std::process::exit(1);
            }
        },
        None => {
            let mut buf = String::new();
            if let Err(e) = io::stdin().read_to_string(&mut buf) {
                println!("{}", error_json(None, &format!("read stdin failed: {}", e)));
                std::process::exit(1);
            }
            buf
        }
    };

    let mut req = match parse_json(&raw) {
        Ok(v) => v,
        Err(e) => {
            println!("{}", error_json(None, &format!("invalid json: {}", e)));
            std::process::exit(1);
        }
    };
    if let (Some(op), Json::Obj(ref mut map)) = (op_override, &mut req) {
        map.insert("op".into(), Json::Str(op));
    }

    let mut store = PartitionStore::new();
    println!("{}", handle_request(&req, &mut store));
}
