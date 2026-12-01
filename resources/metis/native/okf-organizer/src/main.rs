//! Mantu Intelligence Open Knowledge Format (OKF) Daily Self-Cleaning Organizer.
//! Zero external crates: compiles fast on macOS (arm64/x64) and Windows (x64), runs in <5ms.
//! Follows https://second-brain-mantu.vercel.app/fr:
//! - 7 top-level OKF folders: people/, organizations/, projects/, decisions/, meetings/, topics/, sources/
//! - YAML frontmatter (`type` required + title, description, tags, timestamp, managed_by: metis-okf)
//! - Standard relative markdown links between concepts
//! - Per-folder index.md + root index.md + append-only root log.md
//! - Self-cleaning: prunes stale managed files only (never deletes user-authored notes).

use std::collections::{BTreeMap, BTreeSet};
use std::env;
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::time::Instant;

const MANAGED_MARKER: &str = "managed_by: metis-okf";

#[allow(dead_code)]
#[derive(Debug, Clone)]
enum Json {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<Json>),
    Obj(BTreeMap<String, Json>),
}

impl Json {
    fn as_obj(&self) -> Option<&BTreeMap<String, Json>> {
        match self {
            Json::Obj(m) => Some(m),
            _ => None,
        }
    }
    fn as_arr(&self) -> Option<&Vec<Json>> {
        match self {
            Json::Arr(v) => Some(v),
            _ => None,
        }
    }
    fn as_str(&self) -> Option<&str> {
        match self {
            Json::Str(s) => Some(s.as_str()),
            _ => None,
        }
    }
    fn get(&self, key: &str) -> Option<&Json> {
        self.as_obj()?.get(key)
    }
    fn get_str(&self, key: &str) -> String {
        self.get(key)
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string()
    }
    fn get_str_list(&self, key: &str) -> Vec<String> {
        self.get(key)
            .and_then(|v| v.as_arr())
            .map(|arr| {
                arr.iter()
                    .filter_map(|x| x.as_str())
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect()
            })
            .unwrap_or_default()
    }
}

struct Parser<'a> {
    b: &'a [u8],
    i: usize,
}

impl<'a> Parser<'a> {
    fn new(s: &'a str) -> Self {
        Self { b: s.as_bytes(), i: 0 }
    }
    fn skip_ws(&mut self) {
        while self.i < self.b.len() && matches!(self.b[self.i], b' ' | b'\n' | b'\r' | b'\t') {
            self.i += 1;
        }
    }
    fn parse(&mut self) -> Result<Json, String> {
        self.skip_ws();
        if self.i >= self.b.len() {
            return Err("unexpected EOF".into());
        }
        match self.b[self.i] {
            b'{' => self.parse_obj(),
            b'[' => self.parse_arr(),
            b'"' => self.parse_str().map(Json::Str),
            b't' => self.expect_lit(b"true", Json::Bool(true)),
            b'f' => self.expect_lit(b"false", Json::Bool(false)),
            b'n' => self.expect_lit(b"null", Json::Null),
            b'-' | b'0'..=b'9' => self.parse_num(),
            c => Err(format!("unexpected byte {} at {}", c, self.i)),
        }
    }
    fn expect_lit(&mut self, lit: &[u8], val: Json) -> Result<Json, String> {
        if self.b[self.i..].starts_with(lit) {
            self.i += lit.len();
            Ok(val)
        } else {
            Err(format!("invalid literal at {}", self.i))
        }
    }
    fn parse_num(&mut self) -> Result<Json, String> {
        let start = self.i;
        if self.i < self.b.len() && self.b[self.i] == b'-' {
            self.i += 1;
        }
        while self.i < self.b.len() && matches!(self.b[self.i], b'0'..=b'9' | b'.' | b'e' | b'E' | b'+' | b'-') {
            self.i += 1;
        }
        let s = std::str::from_utf8(&self.b[start..self.i]).map_err(|e| e.to_string())?;
        let n: f64 = s.parse().map_err(|e: std::num::ParseFloatError| e.to_string())?;
        Ok(Json::Num(n))
    }
    fn parse_str(&mut self) -> Result<String, String> {
        self.i += 1; // opening quote
        let mut out = String::new();
        while self.i < self.b.len() {
            let c = self.b[self.i];
            if c == b'"' {
                self.i += 1;
                return Ok(out);
            }
            if c == b'\\' {
                self.i += 1;
                if self.i >= self.b.len() {
                    return Err("unterminated escape".into());
                }
                match self.b[self.i] {
                    b'"' => { out.push('"'); self.i += 1; }
                    b'\\' => { out.push('\\'); self.i += 1; }
                    b'/' => { out.push('/'); self.i += 1; }
                    b'b' => { out.push('\x08'); self.i += 1; }
                    b'f' => { out.push('\x0c'); self.i += 1; }
                    b'n' => { out.push('\n'); self.i += 1; }
                    b'r' => { out.push('\r'); self.i += 1; }
                    b't' => { out.push('\t'); self.i += 1; }
                    b'u' => {
                        self.i += 1;
                        if self.i + 4 > self.b.len() {
                            return Err("short unicode escape".into());
                        }
                        let hex = std::str::from_utf8(&self.b[self.i..self.i + 4]).map_err(|e| e.to_string())?;
                        let code = u32::from_str_radix(hex, 16).map_err(|e| e.to_string())?;
                        self.i += 4;
                        if (0xD800..=0xDBFF).contains(&code)
                            && self.i + 6 <= self.b.len()
                            && self.b[self.i] == b'\\'
                            && self.b[self.i + 1] == b'u'
                        {
                            let lo_hex = std::str::from_utf8(&self.b[self.i + 2..self.i + 6]).map_err(|e| e.to_string())?;
                            let lo = u32::from_str_radix(lo_hex, 16).map_err(|e| e.to_string())?;
                            if (0xDC00..=0xDFFF).contains(&lo) {
                                let cp = 0x10000 + (((code - 0xD800) << 10) | (lo - 0xDC00));
                                if let Some(ch) = char::from_u32(cp) {
                                    out.push(ch);
                                }
                                self.i += 6;
                                continue;
                            }
                        }
                        if let Some(ch) = char::from_u32(code) {
                            out.push(ch);
                        }
                    }
                    other => return Err(format!("bad escape {}", other)),
                }
            } else {
                let rest = std::str::from_utf8(&self.b[self.i..]).map_err(|e| e.to_string())?;
                let ch = rest.chars().next().ok_or("utf8 err")?;
                out.push(ch);
                self.i += ch.len_utf8();
            }
        }
        Err("unterminated string".into())
    }
    fn parse_arr(&mut self) -> Result<Json, String> {
        self.i += 1;
        let mut arr = Vec::new();
        self.skip_ws();
        if self.i < self.b.len() && self.b[self.i] == b']' {
            self.i += 1;
            return Ok(Json::Arr(arr));
        }
        loop {
            arr.push(self.parse()?);
            self.skip_ws();
            if self.i >= self.b.len() {
                return Err("unterminated array".into());
            }
            match self.b[self.i] {
                b',' => { self.i += 1; }
                b']' => { self.i += 1; return Ok(Json::Arr(arr)); }
                c => return Err(format!("expected , or ] got {}", c)),
            }
        }
    }
    fn parse_obj(&mut self) -> Result<Json, String> {
        self.i += 1;
        let mut map = BTreeMap::new();
        self.skip_ws();
        if self.i < self.b.len() && self.b[self.i] == b'}' {
            self.i += 1;
            return Ok(Json::Obj(map));
        }
        loop {
            self.skip_ws();
            if self.i >= self.b.len() || self.b[self.i] != b'"' {
                return Err(format!("expected key at {}", self.i));
            }
            let key = self.parse_str()?;
            self.skip_ws();
            if self.i >= self.b.len() || self.b[self.i] != b':' {
                return Err(format!("expected : at {}", self.i));
            }
            self.i += 1;
            let val = self.parse()?;
            map.insert(key, val);
            self.skip_ws();
            if self.i >= self.b.len() {
                return Err("unterminated object".into());
            }
            match self.b[self.i] {
                b',' => { self.i += 1; }
                b'}' => { self.i += 1; return Ok(Json::Obj(map)); }
                c => return Err(format!("expected , or }} got {}", c)),
            }
        }
    }
}

fn is_reserved_slug(slug: &str) -> bool {
    matches!(
        slug,
        "index"
            | "con"
            | "prn"
            | "aux"
            | "nul"
            | "com1"
            | "com2"
            | "com3"
            | "com4"
            | "com5"
            | "com6"
            | "com7"
            | "com8"
            | "com9"
            | "lpt1"
            | "lpt2"
            | "lpt3"
            | "lpt4"
            | "lpt5"
            | "lpt6"
            | "lpt7"
            | "lpt8"
            | "lpt9"
    )
}

fn slugify(raw: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in raw.trim().to_lowercase().chars() {
        let mapped = match ch {
            'a'..='z' | '0'..='9' => Some(ch),
            'é' | 'è' | 'ê' | 'ë' => Some('e'),
            'à' | 'â' | 'ä' => Some('a'),
            'î' | 'ï' => Some('i'),
            'ô' | 'ö' => Some('o'),
            'ù' | 'û' | 'ü' => Some('u'),
            'ç' => Some('c'),
            _ => None,
        };
        if let Some(c) = mapped {
            out.push(c);
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    let base = if trimmed.is_empty() {
        "untitled".into()
    } else if trimmed.len() > 72 {
        trimmed[..72].trim_matches('-').to_string()
    } else {
        trimmed
    };
    if is_reserved_slug(&base) {
        format!("{}-note", base)
    } else {
        base
    }
}

fn yaml_escape(s: &str) -> String {
    let cleaned = s.replace('\r', " ").replace('\n', " ");
    let escaped = cleaned.replace('\\', "\\\\").replace('"', "\\\"");
    format!("\"{}\"", escaped.trim())
}

fn md_label(s: &str) -> String {
    s.replace('\r', " ")
        .replace('\n', " ")
        .replace('[', "(")
        .replace(']', ")")
        .trim()
        .to_string()
}

fn is_managed_frontmatter(text: &str) -> bool {
    let rest = match text.strip_prefix("---\n") {
        Some(r) => r,
        None => return false,
    };
    let end = match rest.find("\n---\n") {
        Some(idx) => idx,
        None => return false,
    };
    rest[..end].lines().any(|line| line.trim() == MANAGED_MARKER)
}

fn unique_md_file(base_slug: &str, active: &mut BTreeSet<String>) -> String {
    let first = format!("{}.md", base_slug);
    if active.insert(first.clone()) {
        return first;
    }
    let mut n = 2usize;
    loop {
        let candidate = format!("{}-{}.md", base_slug, n);
        if active.insert(candidate.clone()) {
            return candidate;
        }
        n += 1;
    }
}

fn unique_meeting_md_file(title: &str, date: &str, active: &mut BTreeSet<String>) -> String {
    let base_slug = slugify(title);
    let primary = format!("{}.md", base_slug);
    if active.insert(primary.clone()) {
        return primary;
    }
    if !date.is_empty() {
        let dated_slug = slugify(&format!("{}-{}", base_slug, date));
        return unique_md_file(&dated_slug, active);
    }
    unique_md_file(&base_slug, active)
}

fn write_if_changed(path: &Path, content: &str) -> io::Result<bool> {
    if let Some(parent) = path.parent() {
        if let Ok(pmeta) = fs::symlink_metadata(parent) {
            if pmeta.file_type().is_symlink() {
                return Err(io::Error::new(io::ErrorKind::PermissionDenied, "refusing to write inside symlinked directory"));
            }
        }
        fs::create_dir_all(parent)?;
    }
    if let Ok(meta) = fs::symlink_metadata(path) {
        if meta.file_type().is_symlink() {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, "refusing to overwrite symlink"));
        }
        if let Ok(existing) = fs::read_to_string(path) {
            if existing == content {
                return Ok(false);
            }
        }
    }
    fs::write(path, content)?;
    Ok(true)
}

fn prune_stale_managed(dir: &Path, active_files: &BTreeSet<String>) -> io::Result<usize> {
    // Refuse to list or prune through a symlinked category directory.
    let dir_meta = match fs::symlink_metadata(dir) {
        Ok(m) => m,
        Err(_) => return Ok(0),
    };
    if dir_meta.file_type().is_symlink() || !dir_meta.file_type().is_dir() {
        return Ok(0);
    }
    let mut pruned = 0usize;
    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return Ok(0),
    };
    for entry in entries.flatten() {
        let path = entry.path();
        // Never follow symlinks when pruning.
        let meta = match fs::symlink_metadata(&path) {
            Ok(m) => m,
            Err(_) => continue,
        };
        if !meta.file_type().is_file() {
            continue;
        }
        let name = match path.file_name().and_then(|n| n.to_str()) {
            Some(n) => n.to_string(),
            None => continue,
        };
        if !name.ends_with(".md") || name == "index.md" || active_files.contains(&name) {
            continue;
        }
        // Only remove files whose leading YAML frontmatter carries `managed_by: metis-okf`.
        if let Ok(text) = fs::read_to_string(&path) {
            if is_managed_frontmatter(&text) && fs::remove_file(&path).is_ok() {
                pruned += 1;
            }
        }
    }
    Ok(pruned)
}

fn write_folder_index(dir: &Path, title: &str, desc: &str, items: &[(String, String)], ts: &str) -> io::Result<bool> {
    let mut body = format!(
        "---\ntype: index\ntitle: {}\ndescription: {}\ntimestamp: {}\n{}\n---\n\n# {}\n\n{}\n\n",
        yaml_escape(title),
        yaml_escape(desc),
        yaml_escape(ts),
        MANAGED_MARKER,
        title,
        desc
    );
    if items.is_empty() {
        body.push_str("_No items indexed yet._\n");
    } else {
        for (label, file) in items {
            body.push_str(&format!("- [{}](./{})\n", md_label(label), file));
        }
    }
    write_if_changed(&dir.join("index.md"), &body)
}

fn main() {
    let t0 = Instant::now();
    let args: Vec<String> = env::args().collect();
    let mut out_dir: Option<PathBuf> = None;
    let mut input_path: Option<PathBuf> = None;

    let mut idx = 1;
    while idx < args.len() {
        match args[idx].as_str() {
            "--out" if idx + 1 < args.len() => {
                out_dir = Some(PathBuf::from(&args[idx + 1]));
                idx += 2;
            }
            "--input" if idx + 1 < args.len() => {
                input_path = Some(PathBuf::from(&args[idx + 1]));
                idx += 2;
            }
            _ => idx += 1,
        }
    }

    let out_root = match out_dir {
        Some(p) => p,
        None => {
            eprintln!("usage: okf-organizer --out <okf-dir> [--input <json-file>]");
            std::process::exit(2);
        }
    };

    let raw_json = match input_path {
        Some(p) => fs::read_to_string(&p).unwrap_or_else(|e| {
            eprintln!("failed to read input: {}", e);
            std::process::exit(1);
        }),
        None => {
            let mut buf = String::new();
            io::stdin().read_to_string(&mut buf).unwrap_or_else(|e| {
                eprintln!("failed to read stdin: {}", e);
                std::process::exit(1);
            });
            buf
        }
    };

    let root = Parser::new(&raw_json).parse().unwrap_or_else(|e| {
        eprintln!("invalid JSON input: {}", e);
        std::process::exit(1);
    });

    let ts = {
        let s = root.get_str("generatedAt");
        if s.is_empty() { "unknown".into() } else { s }
    };

    let folders = ["people", "organizations", "projects", "decisions", "meetings", "topics", "sources"];
    for f in folders {
        fs::create_dir_all(out_root.join(f)).unwrap_or_else(|e| {
            eprintln!("mkdir failed: {}", e);
            std::process::exit(1);
        });
    }

    let mut files_written = 0usize;
    let mut files_pruned = 0usize;

    // 1. People
    let mut people_active = BTreeSet::new();
    let mut people_index = Vec::new();
    if let Some(arr) = root.get("people").and_then(|v| v.as_arr()) {
        for item in arr {
            let name = item.get_str("name");
            if name.is_empty() { continue; }
            let slug = slugify(&name);
            let file = unique_md_file(&slug, &mut people_active);
            let role = item.get_str("role");
            let org = item.get_str("organization");
            let email = item.get_str("email");
            let last_met = item.get_str("lastMet");
            let meeting_count = match item.get("meetingCount") {
                Some(Json::Num(n)) if *n >= 1.0 => *n as usize,
                _ => 0,
            };
            let meetings = item.get_str_list("meetings");
            let mut md = format!(
                "---\ntype: person\ntitle: {}\ndescription: {}\ntimestamp: {}\n{}\n---\n\n# {}\n\n",
                yaml_escape(&name),
                yaml_escape(&if role.is_empty() { format!("Contact: {}", name) } else { role.clone() }),
                yaml_escape(&ts),
                MANAGED_MARKER,
                name
            );
            if !role.is_empty() { md.push_str(&format!("- **Role:** {}\n", role)); }
            if !email.is_empty() { md.push_str(&format!("- **Email:** {}\n", email)); }
            if !org.is_empty() {
                md.push_str(&format!("- **Organization:** [{}](../organizations/{}.md)\n", org, slugify(&org)));
            }
            if !last_met.is_empty() {
                if meeting_count > 1 {
                    md.push_str(&format!("- **Last met:** {} ({} meetings)\n", last_met, meeting_count));
                } else {
                    md.push_str(&format!("- **Last met:** {}\n", last_met));
                }
            }
            if !meetings.is_empty() {
                md.push_str("\n## Meetings\n\n");
                for m in &meetings {
                    md.push_str(&format!("- [{}](../meetings/{}.md)\n", m, slugify(m)));
                }
            }
            if write_if_changed(&out_root.join("people").join(&file), &md).unwrap_or(false) {
                files_written += 1;
            }
            people_index.push((name, file));
        }
    }
    people_index.sort_by(|a, b| a.0.to_lowercase().cmp(&b.0.to_lowercase()));
    files_pruned += prune_stale_managed(&out_root.join("people"), &people_active).unwrap_or(0);
    if write_folder_index(&out_root.join("people"), "People", "Contacts and stakeholders across meetings.", &people_index, &ts).unwrap_or(false) {
        files_written += 1;
    }

    // 2. Organizations
    let mut orgs_active = BTreeSet::new();
    let mut orgs_index = Vec::new();
    if let Some(arr) = root.get("organizations").and_then(|v| v.as_arr()) {
        for item in arr {
            let name = item.get_str("name");
            if name.is_empty() { continue; }
            let slug = slugify(&name);
            let file = unique_md_file(&slug, &mut orgs_active);
            let domain = item.get_str("domain");
            let people = item.get_str_list("people");
            let projects = item.get_str_list("projects");
            let mut md = format!(
                "---\ntype: organization\ntitle: {}\ndescription: {}\ntimestamp: {}\n{}\n---\n\n# {}\n\n",
                yaml_escape(&name),
                yaml_escape(&format!("Organization / account: {}", name)),
                yaml_escape(&ts),
                MANAGED_MARKER,
                name
            );
            if !domain.is_empty() { md.push_str(&format!("- **Domain:** {}\n", domain)); }
            if !people.is_empty() {
                md.push_str("\n## People\n\n");
                for p in &people { md.push_str(&format!("- [{}](../people/{}.md)\n", p, slugify(p))); }
            }
            if !projects.is_empty() {
                md.push_str("\n## Projects & Deals\n\n");
                for d in &projects { md.push_str(&format!("- [{}](../projects/{}.md)\n", d, slugify(d))); }
            }
            if write_if_changed(&out_root.join("organizations").join(&file), &md).unwrap_or(false) {
                files_written += 1;
            }
            orgs_index.push((name, file));
        }
    }
    orgs_index.sort_by(|a, b| a.0.to_lowercase().cmp(&b.0.to_lowercase()));
    files_pruned += prune_stale_managed(&out_root.join("organizations"), &orgs_active).unwrap_or(0);
    if write_folder_index(&out_root.join("organizations"), "Organizations", "Accounts, clients, and partners.", &orgs_index, &ts).unwrap_or(false) {
        files_written += 1;
    }

    // 3. Projects & Deals
    let mut proj_active = BTreeSet::new();
    let mut proj_index = Vec::new();
    if let Some(arr) = root.get("projects").and_then(|v| v.as_arr()) {
        for item in arr {
            let name = item.get_str("name");
            if name.is_empty() { continue; }
            let slug = slugify(&name);
            let file = unique_md_file(&slug, &mut proj_active);
            let org = item.get_str("organization");
            let stage = item.get_str("stage");
            let value = item.get_str("value");
            let mut md = format!(
                "---\ntype: project\ntitle: {}\ndescription: {}\ntimestamp: {}\n{}\n---\n\n# {}\n\n",
                yaml_escape(&name),
                yaml_escape(&format!("Project / deal: {}", name)),
                yaml_escape(&ts),
                MANAGED_MARKER,
                name
            );
            if !org.is_empty() { md.push_str(&format!("- **Organization:** [{}](../organizations/{}.md)\n", org, slugify(&org))); }
            if !stage.is_empty() { md.push_str(&format!("- **Stage:** {}\n", stage)); }
            if !value.is_empty() { md.push_str(&format!("- **Value:** {}\n", value)); }
            if write_if_changed(&out_root.join("projects").join(&file), &md).unwrap_or(false) {
                files_written += 1;
            }
            proj_index.push((name, file));
        }
    }
    proj_index.sort_by(|a, b| a.0.to_lowercase().cmp(&b.0.to_lowercase()));
    files_pruned += prune_stale_managed(&out_root.join("projects"), &proj_active).unwrap_or(0);
    if write_folder_index(&out_root.join("projects"), "Projects & Deals", "Active opportunities, programs, and initiatives.", &proj_index, &ts).unwrap_or(false) {
        files_written += 1;
    }

    // 4. Decisions & Commitments
    let mut dec_active = BTreeSet::new();
    let mut dec_index = Vec::new();
    if let Some(arr) = root.get("decisions").and_then(|v| v.as_arr()) {
        for (i, item) in arr.iter().enumerate() {
            let title = item.get_str("title");
            if title.is_empty() { continue; }
            let date = item.get_str("date");
            let slug = slugify(&if date.is_empty() { format!("{}-{}", i + 1, title) } else { format!("{}-{}", date, title) });
            let file = unique_md_file(&slug, &mut dec_active);
            let owner = item.get_str("owner");
            let status = item.get_str("status");
            let meeting = item.get_str("meeting");
            let mut md = format!(
                "---\ntype: decision\ntitle: {}\ndescription: {}\ntimestamp: {}\n{}\n---\n\n# {}\n\n",
                yaml_escape(&title),
                yaml_escape(&format!("Decision / commitment ({})", if status.is_empty() { "open" } else { &status })),
                yaml_escape(&if date.is_empty() { ts.clone() } else { date }),
                MANAGED_MARKER,
                title
            );
            if !owner.is_empty() { md.push_str(&format!("- **Owner:** {}\n", owner)); }
            if !status.is_empty() { md.push_str(&format!("- **Status:** {}\n", status)); }
            if !meeting.is_empty() { md.push_str(&format!("- **Source meeting:** [{}](../meetings/{}.md)\n", meeting, slugify(&meeting))); }
            if write_if_changed(&out_root.join("decisions").join(&file), &md).unwrap_or(false) {
                files_written += 1;
            }
            dec_index.push((title, file));
        }
    }
    files_pruned += prune_stale_managed(&out_root.join("decisions"), &dec_active).unwrap_or(0);
    if write_folder_index(&out_root.join("decisions"), "Decisions & Commitments", "Commitments, next steps, and key decisions.", &dec_index, &ts).unwrap_or(false) {
        files_written += 1;
    }

    // 5. Meetings + cross-meeting connections
    let mut mtg_active = BTreeSet::new();
    let mut mtg_index = Vec::new();
    let mut topic_to_meetings: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut connections_count = 0usize;
    if let Some(arr) = root.get("meetings").and_then(|v| v.as_arr()) {
        for item in arr {
            let title = item.get_str("title");
            if title.is_empty() { continue; }
            let date = item.get_str("date");
            let file = unique_meeting_md_file(&title, &date, &mut mtg_active);
            let summary = item.get_str("summary");
            let people = item.get_str_list("people");
            let orgs = item.get_str_list("organizations");
            let projects = item.get_str_list("projects");
            let topics = item.get_str_list("topics");
            let related = item.get_str_list("relatedMeetings");
            connections_count += related.len();
            for t in &topics {
                topic_to_meetings.entry(t.clone()).or_default().push(title.clone());
            }
            let mut md = format!(
                "---\ntype: meeting\ntitle: {}\ndescription: {}\ntimestamp: {}\n{}\n---\n\n# {}\n\n",
                yaml_escape(&title),
                yaml_escape(&if summary.is_empty() { format!("Meeting: {}", title) } else { summary.clone() }),
                yaml_escape(&if date.is_empty() { ts.clone() } else { date.clone() }),
                MANAGED_MARKER,
                title
            );
            if !date.is_empty() { md.push_str(&format!("- **Date:** {}\n", date)); }
            if !summary.is_empty() { md.push_str(&format!("\n## Summary\n\n{}\n", summary)); }
            if !people.is_empty() {
                md.push_str("\n## People\n\n");
                for p in &people { md.push_str(&format!("- [{}](../people/{}.md)\n", p, slugify(p))); }
            }
            if !orgs.is_empty() {
                md.push_str("\n## Organizations\n\n");
                for o in &orgs { md.push_str(&format!("- [{}](../organizations/{}.md)\n", o, slugify(o))); }
            }
            if !projects.is_empty() {
                md.push_str("\n## Projects & Deals\n\n");
                for d in &projects { md.push_str(&format!("- [{}](../projects/{}.md)\n", d, slugify(d))); }
            }
            if !topics.is_empty() {
                md.push_str("\n## Topics\n\n");
                for t in &topics { md.push_str(&format!("- [{}](../topics/{}.md)\n", t, slugify(t))); }
            }
            if !related.is_empty() {
                md.push_str("\n## Connected Meetings\n\n");
                for r in &related { md.push_str(&format!("- [{}](./{}.md)\n", r, slugify(r))); }
            }
            if write_if_changed(&out_root.join("meetings").join(&file), &md).unwrap_or(false) {
                files_written += 1;
            }
            mtg_index.push((title, file));
        }
    }
    files_pruned += prune_stale_managed(&out_root.join("meetings"), &mtg_active).unwrap_or(0);
    if write_folder_index(&out_root.join("meetings"), "Meetings", "Structured meeting briefs and cross-meeting connections.", &mtg_index, &ts).unwrap_or(false) {
        files_written += 1;
    }

    // 6. Topics
    let mut topic_active = BTreeSet::new();
    let mut topic_index = Vec::new();
    for (topic, mtgs) in &topic_to_meetings {
        let slug = slugify(topic);
        let file = unique_md_file(&slug, &mut topic_active);
        let mut md = format!(
            "---\ntype: topic\ntitle: {}\ndescription: {}\ntimestamp: {}\n{}\n---\n\n# {}\n\n## Mentioned In\n\n",
            yaml_escape(topic),
            yaml_escape(&format!("Recurring theme across {} meeting(s)", mtgs.len())),
            yaml_escape(&ts),
            MANAGED_MARKER,
            topic
        );
        for m in mtgs {
            md.push_str(&format!("- [{}](../meetings/{}.md)\n", m, slugify(m)));
        }
        if write_if_changed(&out_root.join("topics").join(&file), &md).unwrap_or(false) {
            files_written += 1;
        }
        topic_index.push((topic.clone(), file));
    }
    files_pruned += prune_stale_managed(&out_root.join("topics"), &topic_active).unwrap_or(0);
    if write_folder_index(&out_root.join("topics"), "Topics", "Recurring subjects and strategic themes.", &topic_index, &ts).unwrap_or(false) {
        files_written += 1;
    }

    // 7. Sources
    let source_md = format!(
        "---\ntype: data-source\ntitle: \"Métis Meetings & Mantu Intelligence\"\ndescription: \"Local-first meeting knowledge base organized in Open Knowledge Format (OKF).\"\ntimestamp: {}\n{}\n---\n\n# Métis Meetings & Mantu Intelligence\n\n- **Format:** Open Knowledge Format (OKF)\n- **Cadence:** Self-cleaning once per day when the device is open, plus on-demand Force Run.\n",
        yaml_escape(&ts),
        MANAGED_MARKER
    );
    if write_if_changed(&out_root.join("sources").join("metis-meetings.md"), &source_md).unwrap_or(false) {
        files_written += 1;
    }
    let src_items = vec![("Métis Meetings & Mantu Intelligence".to_string(), "metis-meetings.md".to_string())];
    if write_folder_index(&out_root.join("sources"), "Sources", "Data sources feeding this second brain.", &src_items, &ts).unwrap_or(false) {
        files_written += 1;
    }

    // Root index.md
    let root_index = format!(
        "---\ntype: index\ntitle: \"Mantu Intelligence Second Brain\"\ndescription: \"Open Knowledge Format (OKF) knowledge base automatically organized and self-cleaned daily by Métis.\"\ntimestamp: {}\n{}\n---\n\n# Mantu Intelligence Second Brain\n\n- [People](./people/index.md) ({})\n- [Organizations](./organizations/index.md) ({})\n- [Projects & Deals](./projects/index.md) ({})\n- [Decisions & Commitments](./decisions/index.md) ({})\n- [Meetings](./meetings/index.md) ({})\n- [Topics](./topics/index.md) ({})\n- [Sources](./sources/index.md) (1)\n\nSee [log.md](./log.md) for the daily self-cleaning audit trail.\n",
        yaml_escape(&ts),
        MANAGED_MARKER,
        people_index.len(),
        orgs_index.len(),
        proj_index.len(),
        dec_index.len(),
        mtg_index.len(),
        topic_index.len()
    );
    if write_if_changed(&out_root.join("index.md"), &root_index).unwrap_or(false) {
        files_written += 1;
    }

    // Append-only root log.md (symlink-safe: refuses to read or overwrite symlinked log.md)
    let log_path = out_root.join("log.md");
    let log_is_symlink = fs::symlink_metadata(&log_path)
        .map(|m| m.file_type().is_symlink())
        .unwrap_or(false);
    if !log_is_symlink {
        let mut log_text = fs::read_to_string(&log_path).unwrap_or_else(|_| {
            "---\ntype: log\ntitle: \"Second Brain Activity Log\"\n---\n\n# Activity Log\n\n".to_string()
        });
        log_text.push_str(&format!(
            "- `{}` · OKF organize & clean: {} meetings, {} people, {} organizations, {} projects, {} decisions, {} topics, {} links (wrote {}, pruned {})\n",
            ts,
            mtg_index.len(),
            people_index.len(),
            orgs_index.len(),
            proj_index.len(),
            dec_index.len(),
            topic_index.len(),
            connections_count,
            files_written,
            files_pruned
        ));
        let _ = write_if_changed(&log_path, &log_text);
    }

    let elapsed_ms = t0.elapsed().as_millis();
    println!(
        "{{\"ok\":true,\"engine\":\"rust-okf-organizer\",\"filesWritten\":{},\"filesPruned\":{},\"people\":{},\"organizations\":{},\"projects\":{},\"decisions\":{},\"meetings\":{},\"topics\":{},\"connections\":{},\"durationMs\":{}}}",
        files_written,
        files_pruned,
        people_index.len(),
        orgs_index.len(),
        proj_index.len(),
        dec_index.len(),
        mtg_index.len(),
        topic_index.len(),
        connections_count,
        elapsed_ms
    );
}
