// Throwaway: runs TinyASR over lists of audio files and prints one JSON line per item.
use std::io::Write;
use std::time::Instant;
use tinyasr::{Event, Models, Options, Session, Transcription, Word};

#[cfg(windows)]
fn memory() -> (u64, u64, u64) {
    #[repr(C)]
    struct Counters {
        cb: u32,
        faults: u32,
        v: [usize; 9],
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetCurrentProcess() -> isize;
        fn K32GetProcessMemoryInfo(process: isize, counters: *mut Counters, cb: u32) -> i32;
    }
    let mut c = Counters { cb: size_of::<Counters>() as u32, faults: 0, v: [0; 9] };
    // SAFETY: the structure is PROCESS_MEMORY_COUNTERS_EX and its size is passed.
    unsafe { K32GetProcessMemoryInfo(GetCurrentProcess(), &mut c, c.cb) };
    // working set, highest working set, private bytes
    (c.v[1] as u64, c.v[0] as u64, c.v[8] as u64)
}
#[cfg(not(windows))]
fn memory() -> (u64, u64, u64) {
    (0, 0, 0)
}

fn memory_json() -> String {
    let (ws, peak, private) = memory();
    format!("\"ws\":{ws},\"peak\":{peak},\"private\":{private}")
}

fn quote(s: &str) -> String {
    let mut o = String::from("\"");
    for c in s.chars() {
        match c {
            '"' => o.push_str("\\\""),
            '\\' => o.push_str("\\\\"),
            c if (c as u32) < 32 => o.push_str(&format!("\\u{:04x}", c as u32)),
            c => o.push(c),
        }
    }
    o.push('"');
    o
}

fn emit(line: String) {
    println!("{{{line}}}");
    std::io::stdout().flush().unwrap();
}

fn audio(path: &str) -> Vec<f32> {
    std::fs::read(path).unwrap().chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect()
}

/// Lines of "id <tab> path <tab> seconds from which words are kept".
fn list(path: &str) -> Vec<(String, String, f32)> {
    std::fs::read_to_string(path)
        .unwrap()
        .lines()
        .filter(|l| !l.is_empty())
        .map(|l| {
            let mut p = l.split('\t');
            (p.next().unwrap().into(), p.next().unwrap().into(), p.next().unwrap().parse().unwrap())
        })
        .collect()
}

fn text(words: &[Word]) -> String {
    let mut o = String::new();
    for w in words {
        if !o.is_empty() && !w.join {
            o.push(' ');
        }
        o.push_str(&w.text);
    }
    o
}

fn collect(events: Vec<Event>, words: &mut Vec<Word>) {
    for e in events {
        match e {
            Event::Commit(w) => words.extend(w),
            Event::Replace(w) => *words = w,
            _ => {}
        }
    }
}

fn load(asr: &str, vad: &str, threads: usize) -> Models {
    let mut m = Models::load_file(asr, vad).unwrap();
    m.set_threads(threads);
    m
}

/// run <mode> <asr> <vad> <lang> <threads> <list>
fn run(a: &[String]) {
    let (mode, lang, threads) = (a[0].as_str(), a[3].as_str(), a[4].parse::<usize>().unwrap());
    let t = Instant::now();
    let m = load(&a[1], &a[2], threads);
    emit(format!("\"load_ms\":{:.1},{}", t.elapsed().as_secs_f64() * 1000.0, memory_json()));
    for (id, path, keep_from) in list(&a[5]) {
        let pcm = audio(&path);
        let mut words: Vec<Word> = Vec::new();
        let mut slowest = 0f64;
        let start = Instant::now();
        match mode {
            "file1" | "file4" => {
                let mut f = Transcription::new(&m, lang, if mode == "file1" { 1 } else { 4 }).unwrap();
                f.push(&pcm);
                f.finish();
                let mut at = Instant::now();
                while let Some(piece) = f.next() {
                    slowest = slowest.max(at.elapsed().as_secs_f64() * 1000.0);
                    words.extend(piece);
                    at = Instant::now();
                }
            }
            "session" | "sessiontrack" => {
                let mut s = Session::new(&m, lang, Options::default()).unwrap();
                // one window: everything at once; a track: 320 ms at a time, as live audio arrives
                let step = if mode == "session" { pcm.len().max(1) } else { 5120 };
                for chunk in pcm.chunks(step) {
                    let at = Instant::now();
                    collect(s.push(chunk), &mut words);
                    slowest = slowest.max(at.elapsed().as_secs_f64() * 1000.0);
                }
                let at = Instant::now();
                collect(s.finish(), &mut words);
                slowest = slowest.max(at.elapsed().as_secs_f64() * 1000.0);
            }
            _ => panic!("unknown mode"),
        }
        let ms = start.elapsed().as_secs_f64() * 1000.0;
        let kept: Vec<Word> = words.into_iter().filter(|w| keep_from <= 0.0 || w.start >= keep_from - 0.05).collect();
        let timed: Vec<String> = if mode == "sessiontrack" || pcm.len() > 16000 * 40 {
            kept.iter().map(|w| format!("[{:.2},{}]", w.start, quote(&w.text))).collect()
        } else {
            Vec::new()
        };
        emit(format!("\"id\":{},\"ms\":{ms:.1},\"slowest\":{slowest:.1},\"text\":{},\"words\":[{}]", quote(&id), quote(&text(&kept)), timed.join(",")));
    }
    emit(format!("\"end\":true,{}", memory_json()));
}

/// lid <tinylid> <vad> <list>
fn lid(a: &[String]) {
    let t = Instant::now();
    let mut l = tinyasr::lid::Model::from_bytes(&std::fs::read(&a[0]).unwrap()).unwrap();
    l.set_vad(&std::fs::read(&a[1]).unwrap()).unwrap();
    emit(format!("\"load_ms\":{:.1},\"languages\":{},{}", t.elapsed().as_secs_f64() * 1000.0, l.languages().len(), memory_json()));
    let all: Vec<String> = l.languages().to_vec();
    let all: Vec<&str> = all.iter().map(String::as_str).filter(|c| *c != "other" && *c != "nospeech").collect();
    for (id, path, _) in list(&a[2]) {
        let pcm = audio(&path);
        let at = Instant::now();
        let two = l.detect(&pcm, &["en", "fr"]);
        let ms = at.elapsed().as_secs_f64() * 1000.0;
        let any = l.detect(&pcm, &all);
        let show = |r: &Option<(String, f32)>| r.as_ref().map_or("\"\",0".into(), |(c, p)| format!("{},{p:.3}", quote(c)));
        emit(format!("\"id\":{},\"ms\":{ms:.1},\"two\":[{}],\"all\":[{}]", quote(&id), show(&two), show(&any)));
    }
    emit(format!("\"end\":true,{}", memory_json()));
}

/// two <asr en> <asr fr> <vad> <threads> <list of "lang <tab> path <tab> 0">
fn two(a: &[String]) {
    let threads = a[3].parse::<usize>().unwrap();
    emit(format!("\"stage\":\"start\",{}", memory_json()));
    let en = load(&a[0], &a[2], threads);
    emit(format!("\"stage\":\"one model\",{}", memory_json()));
    let fr = load(&a[1], &a[2], threads);
    emit(format!("\"stage\":\"two models\",{}", memory_json()));
    for (lang, path, _) in list(&a[4]) {
        let pcm = audio(&path);
        let at = Instant::now();
        let m = if lang == "en" { &en } else { &fr };
        let mut f = Transcription::new(m, &lang, 4).unwrap();
        let new_ms = at.elapsed().as_secs_f64() * 1000.0;
        f.push(&pcm);
        f.finish();
        let mut words: Vec<Word> = Vec::new();
        while let Some(piece) = f.next() {
            words.extend(piece);
        }
        emit(format!("\"id\":{},\"new_ms\":{new_ms:.2},\"ms\":{:.1},\"text\":{}", quote(&lang), at.elapsed().as_secs_f64() * 1000.0, quote(&text(&words))));
    }
    emit(format!("\"end\":true,{}", memory_json()));
}

/// damaged <asr|vad|lid> <damaged file> <good asr> <good vad>: says what the loader returned.
fn damaged(a: &[String]) {
    let result: Result<(), String> = match a[0].as_str() {
        "asr" => Models::load_file(&a[1], &a[3]).map(|_| ()).map_err(str::to_string),
        "vad" => Models::load_file(&a[2], &a[1]).map(|_| ()).map_err(str::to_string),
        _ => tinyasr::lid::Model::from_bytes(&std::fs::read(&a[1]).unwrap()).map(|_| ()).map_err(str::to_string),
    };
    match result {
        Ok(()) => emit("\"loaded\":true".into()),
        Err(e) => emit(format!("\"error\":{}", quote(&e))),
    }
}

fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    match a[0].as_str() {
        "run" => run(&a[1..]),
        "lid" => lid(&a[1..]),
        "two" => two(&a[1..]),
        "damaged" => damaged(&a[1..]),
        _ => panic!("unknown command"),
    }
}
