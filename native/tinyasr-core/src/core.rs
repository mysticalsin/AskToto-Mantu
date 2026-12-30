//! Input checks, lifetimes and calls into the vendored library. Every call is inside `catch_unwind`, so a panic is
//! an error for the caller. A failed decode is always an error, never an empty result (the app reads that as silence).

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::Arc;

/// Commit of the vendored library (UPSTREAM.md).
pub const UPSTREAM_COMMIT: &str = "c2e03f26442ab2e4b9e14c3919a85eede2f86d84";

/// 30 s of 16 kHz mono.
pub const MAX_SAMPLES: usize = 30 * tinyasr::SAMPLE_RATE as usize;
const MAX_THREADS: u32 = 16;
const MAX_BEAM: u32 = 16;
const MAX_PHRASES: usize = 1000;
const MAX_PHRASE_BYTES: usize = 200;
const MAX_CANDIDATES: usize = 200;

/// A loaded model that can be let go at any time. A running call holds its own reference, so the memory is freed
/// when the last one ends.
pub struct Held<T>(Option<Arc<T>>);

impl<T> Held<T> {
    pub fn new(value: T) -> Self {
        Held(Some(Arc::new(value)))
    }

    pub fn get(&self) -> Result<Arc<T>, String> {
        self.0.clone().ok_or_else(|| "the model was disposed".to_string())
    }

    pub fn dispose(&mut self) {
        self.0 = None;
    }
}

/// Runs `body`; a panic becomes an error.
pub fn guarded<R>(body: impl FnOnce() -> Result<R, String>) -> Result<R, String> {
    catch_unwind(AssertUnwindSafe(body)).unwrap_or_else(|_| Err("the speech library failed".to_string()))
}

pub fn check_audio(pcm: &[f32]) -> Result<(), String> {
    if pcm.is_empty() {
        return Err("no audio".to_string());
    }
    if pcm.len() > MAX_SAMPLES {
        return Err("audio is longer than 30 seconds".to_string());
    }
    if pcm.iter().any(|s| !s.is_finite()) {
        return Err("audio has a sample that is not a number".to_string());
    }
    Ok(())
}

fn threads(wanted: u32) -> usize {
    wanted.clamp(1, MAX_THREADS) as usize
}

pub fn load_models(pack: &[u8], voice_detector: &[u8], wanted_threads: u32) -> Result<tinyasr::Models, String> {
    guarded(|| {
        let mut models = tinyasr::Models::load(tinyasr::Files { asr: pack, vad: voice_detector }).map_err(str::to_string)?;
        models.set_threads(threads(wanted_threads));
        Ok(models)
    })
}

pub struct Request {
    pub language: String,
    pub beam: u32,
    pub phrases: Vec<String>,
    pub phrase_score: f32,
}

/// One finished window, the whole of it in one go.
pub fn transcribe(models: &tinyasr::Models, pcm: &[f32], request: &Request) -> Result<Vec<tinyasr::Word>, String> {
    check_audio(pcm)?;
    let language = request.language.trim();
    if language.is_empty() {
        return Err("no language given".to_string());
    }
    if request.phrases.len() > MAX_PHRASES || request.phrases.iter().any(|p| p.len() > MAX_PHRASE_BYTES) {
        return Err("too many or too long context phrases".to_string());
    }
    guarded(|| {
        let beam = request.beam.clamp(1, MAX_BEAM) as usize;
        // a language the model does not have is refused here by the library
        let mut run = tinyasr::Transcription::new(models, language, beam)?;
        if !request.phrases.is_empty() {
            let phrases: Vec<&str> = request.phrases.iter().map(String::as_str).collect();
            run.set_context_phrases(&phrases, request.phrase_score);
        }
        run.push(pcm);
        run.finish();
        Ok(run.flatten().collect())
    })
}

pub fn load_detector(detector: &[u8], voice_detector: &[u8], wanted_threads: u32) -> Result<tinyasr::lid::Model, String> {
    guarded(|| {
        let mut model = tinyasr::lid::Model::from_bytes(detector).map_err(str::to_string)?;
        model.set_vad(voice_detector).map_err(str::to_string)?;
        model.set_threads(threads(wanted_threads));
        Ok(model)
    })
}

/// The candidate that is spoken, or `None` when no speech was heard or the model knows no candidate. An empty list
/// is refused: the library would then choose among every language it has.
pub fn detect(model: &tinyasr::lid::Model, pcm: &[f32], candidates: &[String]) -> Result<Option<(String, f32)>, String> {
    check_audio(pcm)?;
    if candidates.is_empty() || candidates.len() > MAX_CANDIDATES || candidates.iter().any(|c| c.trim().is_empty()) {
        return Err("no candidate languages given".to_string());
    }
    guarded(|| {
        let candidates: Vec<&str> = candidates.iter().map(|c| c.trim()).collect();
        Ok(model.detect(pcm, &candidates))
    })
}
