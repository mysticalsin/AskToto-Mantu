//! Mantu Intelligence Native Rust Auto-Ontology Engine (`ontology-engine`).
//!
//! Modes:
//! - `--serve`: Persistent NDJSON stdio daemon. Keeps compiled ontology snapshots in RAM
//!   keyed by `partitionKey` (G19 multi-owner isolation) for sub-millisecond `< 0.5 ms` queries.
//! - `--op <compile|query|export_yaml> [--input <file>]`: One-shot CLI mode (reads file or stdin).

mod json;
mod ontology;

use json::{parse_json, to_json_string, Json};
use ontology::{
    compile_ontology, compiled_to_json, export_ossie_yaml, parse_compile_input, query_ontology,
    query_to_json, CompiledOntology,
};
use std::collections::{BTreeMap, HashMap};
use std::env;
use std::fs;
use std::io::{self, BufRead, Read, Write};

const MAX_PARTITIONS_IN_RAM: usize = 8;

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

fn handle_request(
    req: &Json,
    store: &mut HashMap<String, CompiledOntology>,
) -> String {
    let id = req.get("id");
    let op = req.get_str("op");
    let partition = {
        let p = req.get_str("partitionKey");
        if p.is_empty() {
            "default".to_string()
        } else {
            p
        }
    };

    match op.as_str() {
        "ping" => {
            let mut m = BTreeMap::new();
            m.insert("ok".into(), Json::Bool(true));
            m.insert("engine".into(), Json::Str("rust-ontology-engine".into()));
            m.insert("partitions".into(), Json::Num(store.len() as f64));
            attach_id(Json::Obj(m), id)
        }
        "evict" => {
            if partition == "*" {
                store.clear();
            } else {
                store.remove(&partition);
            }
            let mut m = BTreeMap::new();
            m.insert("ok".into(), Json::Bool(true));
            attach_id(Json::Obj(m), id)
        }
        "compile" => {
            let payload = req.get("payload").unwrap_or(req);
            let (revision, nodes, edges, readings, threshold) = parse_compile_input(payload);
            let compiled = compile_ontology(revision, nodes, edges, readings, threshold);
            let resp = compiled_to_json(&compiled);
            if store.len() >= MAX_PARTITIONS_IN_RAM && !store.contains_key(&partition) {
                store.clear();
            }
            store.insert(partition, compiled);
            attach_id(resp, id)
        }
        "query" => {
            let query_text = req.get_str("query");
            let max_paths = req.get_usize("maxPaths", 12);
            if let Some(compiled) = store.get(&partition) {
                let res = query_ontology(compiled, &query_text, max_paths);
                attach_id(query_to_json(&res), id)
            } else if let Some(payload) = req.get("payload") {
                let (revision, nodes, edges, readings, threshold) = parse_compile_input(payload);
                let compiled = compile_ontology(revision, nodes, edges, readings, threshold);
                let res = query_ontology(&compiled, &query_text, max_paths);
                store.insert(partition, compiled);
                attach_id(query_to_json(&res), id)
            } else {
                error_json(id, "ontology partition not compiled yet")
            }
        }
        "export_yaml" => {
            if let Some(compiled) = store.get(&partition) {
                let yaml = export_ossie_yaml(compiled);
                let mut m = BTreeMap::new();
                m.insert("ok".into(), Json::Bool(true));
                m.insert("engine".into(), Json::Str("rust-ontology-engine".into()));
                m.insert("yaml".into(), Json::Str(yaml));
                attach_id(Json::Obj(m), id)
            } else if let Some(payload) = req.get("payload") {
                let (revision, nodes, edges, readings, threshold) = parse_compile_input(payload);
                let compiled = compile_ontology(revision, nodes, edges, readings, threshold);
                let yaml = export_ossie_yaml(&compiled);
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

fn run_serve() -> io::Result<()> {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = io::BufWriter::new(stdout.lock());
    let mut store: HashMap<String, CompiledOntology> = HashMap::new();

    for line_res in stdin.lock().lines() {
        let line = line_res?;
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let response = match parse_json(trimmed) {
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

    let mut store: HashMap<String, CompiledOntology> = HashMap::new();
    println!("{}", handle_request(&req, &mut store));
}
