//! napi entry. One below-normal worker owns the engine and its buffers.

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::{Condvar, Mutex, OnceLock};
use std::thread;

use napi::bindgen_prelude::Buffer;
use napi_derive::napi;

mod audio;
mod cache;
mod engine;
mod preprocess;
mod recall;
mod tile;
mod vision;
#[cfg(target_os = "macos")]
mod vision_mac;
#[cfg(target_os = "windows")]
mod vision_win;

use cache::TextCache;
use engine::{Engine, Mode, ReadOut};
use vision::Line;

struct Job {
    ptr: usize,
    len: usize,
    width: u32,
    height: u32,
    accurate: bool,
}

struct Mail {
    job: Option<Job>,
    result: Option<ReadOut>,
    bytes: u32,
}

struct Gate {
    mail: Mutex<Mail>,
    wake: Condvar,
}

fn shared() -> &'static Gate {
    static GATE: OnceLock<Gate> = OnceLock::new();
    GATE.get_or_init(|| Gate {
        mail: Mutex::new(Mail { job: None, result: None, bytes: 0 }),
        wake: Condvar::new(),
    })
}

fn ensure_worker() {
    static STARTED: OnceLock<()> = OnceLock::new();
    STARTED.get_or_init(|| {
        thread::Builder::new().name("metis-ocr".into()).spawn(worker).expect("ocr worker");
    });
}

fn worker() {
    below_normal();
    let mut engine = Engine::new();
    let shared = shared();
    loop {
        let job = {
            let mut mail = shared.mail.lock().unwrap_or_else(|poison| poison.into_inner());
            while mail.job.is_none() {
                mail = shared.wake.wait(mail).unwrap_or_else(|poison| poison.into_inner());
            }
            mail.job.take().unwrap()
        };
        let pixels = unsafe { std::slice::from_raw_parts(job.ptr as *const u8, job.len) };
        let mode = if job.accurate { Mode::Accurate } else { Mode::Fast };
        let read = catch_unwind(AssertUnwindSafe(|| engine.read(pixels, job.width, job.height, mode)));
        let result = read.unwrap_or(ReadOut {
            ok: false,
            code: "vision-failed",
            width: 0,
            height: 0,
            lines: Vec::new(),
            cache: "full",
        });
        let mut mail = shared.mail.lock().unwrap_or_else(|poison| poison.into_inner());
        mail.bytes = engine.buffer_bytes();
        mail.result = Some(result);
        shared.wake.notify_one();
    }
}

#[cfg(target_os = "macos")]
fn below_normal() {
    unsafe extern "C" {
        fn setpriority(which: i32, who: u32, prio: i32) -> i32;
    }
    unsafe {
        // Niceness 10 keeps the worker below the audio thread. Utility QoS deadlocks the accurate
        // recognizer: its on-device compiler waits on a lock that never runs at that class.
        setpriority(0, 0, 10);
    }
}

#[cfg(target_os = "windows")]
fn below_normal() {
    unsafe extern "C" {
        fn GetCurrentThread() -> isize;
        fn SetThreadPriority(thread: isize, priority: i32) -> i32;
    }
    unsafe {
        SetThreadPriority(GetCurrentThread(), -1);
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn below_normal() {}

fn text_cache() -> &'static Mutex<TextCache> {
    static CACHE: OnceLock<Mutex<TextCache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(TextCache::new(32)))
}

#[napi(object)]
pub struct OcrLine {
    pub text: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub confidence: f64,
}

#[napi(object)]
pub struct OcrReadResult {
    pub ok: bool,
    pub code: String,
    pub width: u32,
    pub height: u32,
    pub lines: Vec<OcrLine>,
    pub cache: String,
    pub engine: String,
}

#[napi(object)]
pub struct TilePlan {
    pub kind: String,
    pub tiles: Vec<u32>,
    pub x: u32,
    pub y: u32,
    pub w: u32,
    pub h: u32,
}

fn submit(pixels: &[u8], width: u32, height: u32, accurate: bool) -> ReadOut {
    let shared = shared();
    ensure_worker();
    {
        let mut mail = shared.mail.lock().unwrap_or_else(|poison| poison.into_inner());
        mail.result = None;
        mail.job = Some(Job {
            ptr: pixels.as_ptr() as usize,
            len: pixels.len(),
            width,
            height,
            accurate,
        });
        shared.wake.notify_one();
    }
    // On macOS, accurate Vision recognition hops to the process main thread, so wait must pump CFRunLoop.
    // On Windows/other platforms, wait directly on the Condvar with zero polling latency.
    #[cfg(target_os = "macos")]
    loop {
        {
            let mut mail = shared.mail.lock().unwrap_or_else(|poison| poison.into_inner());
            if let Some(result) = mail.result.take() {
                return result;
            }
        }
        pump_main();
    }
    #[cfg(not(target_os = "macos"))]
    {
        let mut mail = shared.mail.lock().unwrap_or_else(|poison| poison.into_inner());
        loop {
            if let Some(result) = mail.result.take() {
                return result;
            }
            mail = shared.wake.wait(mail).unwrap_or_else(|poison| poison.into_inner());
        }
    }
}

#[cfg(target_os = "macos")]
fn pump_main() {
    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        static kCFRunLoopDefaultMode: *const std::ffi::c_void;
        fn CFRunLoopRunInMode(
            mode: *const std::ffi::c_void,
            seconds: f64,
            return_after_source: u8,
        ) -> i32;
    }
    unsafe {
        CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.01, 1);
    }
}

#[napi(js_name = "ocrRead")]
pub fn ocr_read(pixels: Buffer, width: u32, height: u32, mode: String) -> OcrReadResult {
    let read = submit(pixels.as_ref(), width, height, mode == "accurate");
    OcrReadResult {
        ok: read.ok,
        code: read.code.to_string(),
        width: read.width,
        height: read.height,
        lines: read.lines.into_iter().map(line_out).collect(),
        cache: read.cache.to_string(),
        engine: vision::engine_kind().to_string(),
    }
}

fn line_out(line: Line) -> OcrLine {
    OcrLine { text: line.text, x: line.x, y: line.y, w: line.w, h: line.h, confidence: line.confidence }
}

#[napi(js_name = "tileHashes")]
pub fn tile_hashes(pixels: Buffer, width: u32, height: u32) -> Vec<String> {
    tile::hashes(pixels.as_ref(), width, height).into_iter().map(tile::hex).collect()
}

#[napi(js_name = "diffTileHashes")]
pub fn diff_tile_hashes(previous: Vec<String>, next: Vec<String>) -> Vec<u32> {
    match tile::diff(&previous, &next) {
        Some(changed) => changed.into_iter().map(|index| index as u32).collect(),
        // A list that is not 64 tiles is not "nothing changed". Callers treat an empty
        // diff as reuse, so an unusable list reports every tile.
        None => (0..tile::TILES as u32).collect(),
    }
}

#[napi(js_name = "planTiles")]
pub fn plan_tiles(previous: Vec<String>, next: Vec<String>, width: u32, height: u32) -> TilePlan {
    let planned = tile::plan(&previous, &next, width, height);
    TilePlan {
        kind: planned.kind.to_string(),
        tiles: planned.tiles,
        x: planned.rect.x,
        y: planned.rect.y,
        w: planned.rect.w,
        h: planned.rect.h,
    }
}

#[napi(js_name = "rememberTile")]
pub fn remember_tile(key: String, text: String) {
    let mut cache = text_cache().lock().unwrap_or_else(|poison| poison.into_inner());
    cache.put(key, text);
}

#[napi(js_name = "recallTile")]
pub fn recall_tile(key: String) -> Option<String> {
    let cache = text_cache().lock().unwrap_or_else(|poison| poison.into_inner());
    cache.get(&key).map(str::to_string)
}

#[napi(js_name = "resetTileCache")]
pub fn reset_tile_cache() {
    let mut cache = text_cache().lock().unwrap_or_else(|poison| poison.into_inner());
    cache.reset();
}

#[napi(js_name = "bufferBytes")]
pub fn buffer_bytes() -> u32 {
    let mail = shared().mail.lock().unwrap_or_else(|poison| poison.into_inner());
    mail.bytes
}

#[napi(js_name = "engineKind")]
pub fn engine_kind() -> String {
    vision::engine_kind().to_string()
}

#[napi(object)]
pub struct JsRecallCandidate {
    pub text_norm: String,
    pub subject_norm: String,
    pub date: String,
}

#[napi(object)]
pub struct JsRecallScore {
    pub score: f64,
    pub distinct_coverage: f64,
    pub coverage_bucket: u32,
    pub subject_hit: bool,
    pub temporal_hit: bool,
}

#[napi(object)]
pub struct JsPcm16Stats {
    pub rms: f64,
    pub peak: f64,
    pub zero_crossings: u32,
    pub sample_count: u32,
}

#[napi(js_name = "scoreRecallBatch")]
pub fn score_recall_batch_napi(
    candidates: Vec<JsRecallCandidate>,
    raw_tokens: Vec<String>,
    temporal_start: Option<String>,
    temporal_end: Option<String>,
    now_ms: f64,
) -> Vec<JsRecallScore> {
    let inputs: Vec<recall::RecallCandidateIn> = candidates
        .into_iter()
        .map(|c| recall::RecallCandidateIn {
            text_norm: c.text_norm,
            subject_norm: c.subject_norm,
            date: c.date,
        })
        .collect();
    recall::score_recall_batch(
        &inputs,
        &raw_tokens,
        temporal_start.as_deref(),
        temporal_end.as_deref(),
        now_ms,
    )
    .into_iter()
    .map(|r| JsRecallScore {
        score: r.score,
        distinct_coverage: r.distinct_coverage,
        coverage_bucket: r.coverage_bucket,
        subject_hit: r.subject_hit,
        temporal_hit: r.temporal_hit,
    })
    .collect()
}

#[napi(js_name = "scoreRecallBatchPacked")]
pub fn score_recall_batch_packed_napi(
    packed_candidates: String,
    raw_tokens: Vec<String>,
    temporal_start: Option<String>,
    temporal_end: Option<String>,
    now_ms: f64,
) -> Buffer {
    Buffer::from(recall::score_recall_packed(
        &packed_candidates,
        &raw_tokens,
        temporal_start.as_deref(),
        temporal_end.as_deref(),
        now_ms,
    ))
}

#[napi(js_name = "editDistanceAtMost")]
pub fn edit_distance_at_most_napi(a: String, b: String, max_dist: u32) -> bool {
    recall::edit_distance_at_most(&a, &b, max_dist as usize)
}

#[napi(js_name = "analyzePcm16")]
pub fn analyze_pcm16_napi(pcm: Buffer) -> JsPcm16Stats {
    let st = audio::analyze_pcm16(pcm.as_ref());
    JsPcm16Stats {
        rms: st.rms,
        peak: st.peak,
        zero_crossings: st.zero_crossings,
        sample_count: st.sample_count,
    }
}

#[napi(js_name = "pcm16ToFloat32")]
pub fn pcm16_to_float32_napi(pcm: Buffer) -> Buffer {
    Buffer::from(audio::pcm16_to_f32_bytes(pcm.as_ref()))
}
