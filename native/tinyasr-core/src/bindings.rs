//! Node-API surface. Audio and model files are copied in, and all work runs on a libuv worker thread.

use std::sync::Arc;

use napi::bindgen_prelude::{AsyncTask, Float32Array, Uint8Array};
use napi::{Env, Task};
use napi_derive::napi;

use crate::core::{self, guarded, Held};

fn failed(reason: String) -> napi::Error {
    napi::Error::from_reason(reason)
}

/// A decode needs one sample past the limit to be refused, never more.
fn window(pcm: &Float32Array) -> Vec<f32> {
    pcm[..pcm.len().min(core::MAX_SAMPLES + 1)].to_vec()
}

#[napi]
pub fn core_version() -> String {
    core::UPSTREAM_COMMIT.to_string()
}

pub struct LoadModel {
    pack: Vec<u8>,
    voice_detector: Vec<u8>,
    threads: u32,
}

impl Task for LoadModel {
    type Output = tinyasr::Models;
    type JsValue = TinyAsrNativeModel;

    fn compute(&mut self) -> napi::Result<Self::Output> {
        let pack = std::mem::take(&mut self.pack);
        core::load_models(&pack, &self.voice_detector, self.threads).map_err(failed)
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> napi::Result<Self::JsValue> {
        Ok(TinyAsrNativeModel(Held::new(output)))
    }
}

#[napi]
pub fn load(pack: Uint8Array, voice_detector: Uint8Array, threads: u32) -> AsyncTask<LoadModel> {
    AsyncTask::new(LoadModel { pack: pack.to_vec(), voice_detector: voice_detector.to_vec(), threads })
}

#[napi(object)]
pub struct TinyAsrOptions {
    pub language: String,
    pub beam: u32,
    pub phrases: Option<Vec<String>>,
    pub phrase_score: Option<f64>,
}

#[napi(object)]
pub struct TinyAsrWord {
    pub text: String,
    pub start: f64,
    pub end: f64,
    /// No space before this word.
    pub join: Option<bool>,
}

pub struct Decode {
    models: Option<Result<Arc<tinyasr::Models>, String>>,
    pcm: Vec<f32>,
    request: core::Request,
}

impl Task for Decode {
    type Output = Vec<tinyasr::Word>;
    type JsValue = Vec<TinyAsrWord>;

    fn compute(&mut self) -> napi::Result<Self::Output> {
        // Taken out of the task, so a disposed model is freed on this thread when the decode ends.
        let models = self.models.take().ok_or_else(|| failed("already run".into()))?.map_err(failed)?;
        core::transcribe(&models, &self.pcm, &self.request).map_err(failed)
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> napi::Result<Self::JsValue> {
        Ok(output
            .into_iter()
            .map(|w| TinyAsrWord {
                text: w.text,
                start: f64::from(w.start),
                end: f64::from(w.end),
                join: w.join.then_some(true),
            })
            .collect())
    }
}

#[napi]
pub struct TinyAsrNativeModel(Held<tinyasr::Models>);

#[napi]
impl TinyAsrNativeModel {
    #[napi]
    pub fn languages(&self) -> napi::Result<Vec<String>> {
        guarded(|| Ok(self.0.get()?.langs().iter().map(|l| (*l).to_string()).collect())).map_err(failed)
    }

    #[napi]
    pub fn transcribe(&self, pcm: Float32Array, options: TinyAsrOptions) -> AsyncTask<Decode> {
        AsyncTask::new(Decode {
            models: Some(self.0.get()),
            pcm: window(&pcm),
            request: core::Request {
                language: options.language,
                beam: options.beam,
                phrases: options.phrases.unwrap_or_default(),
                phrase_score: options.phrase_score.unwrap_or(0.0) as f32,
            },
        })
    }

    #[napi]
    pub fn dispose(&mut self) {
        let _ = guarded(|| {
            self.0.dispose();
            Ok(())
        });
    }
}

pub struct LoadDetector {
    detector: Vec<u8>,
    voice_detector: Vec<u8>,
    threads: u32,
}

impl Task for LoadDetector {
    type Output = tinyasr::lid::Model;
    type JsValue = TinyAsrNativeDetector;

    fn compute(&mut self) -> napi::Result<Self::Output> {
        let detector = std::mem::take(&mut self.detector);
        core::load_detector(&detector, &self.voice_detector, self.threads).map_err(failed)
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> napi::Result<Self::JsValue> {
        Ok(TinyAsrNativeDetector(Held::new(output)))
    }
}

#[napi]
pub fn load_detector(detector: Uint8Array, voice_detector: Uint8Array, threads: u32) -> AsyncTask<LoadDetector> {
    AsyncTask::new(LoadDetector { detector: detector.to_vec(), voice_detector: voice_detector.to_vec(), threads })
}

#[napi(object)]
pub struct TinyAsrLanguage {
    pub language: String,
    pub probability: f64,
}

pub struct Detect {
    model: Option<Result<Arc<tinyasr::lid::Model>, String>>,
    pcm: Vec<f32>,
    candidates: Vec<String>,
}

impl Task for Detect {
    type Output = Option<(String, f32)>;
    type JsValue = Option<TinyAsrLanguage>;

    fn compute(&mut self) -> napi::Result<Self::Output> {
        let model = self.model.take().ok_or_else(|| failed("already run".into()))?.map_err(failed)?;
        core::detect(&model, &self.pcm, &self.candidates).map_err(failed)
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> napi::Result<Self::JsValue> {
        Ok(output.map(|(language, p)| TinyAsrLanguage { language, probability: f64::from(p) }))
    }
}

#[napi]
pub struct TinyAsrNativeDetector(Held<tinyasr::lid::Model>);

#[napi]
impl TinyAsrNativeDetector {
    #[napi]
    pub fn detect(&self, pcm: Float32Array, candidates: Vec<String>) -> AsyncTask<Detect> {
        AsyncTask::new(Detect { model: Some(self.0.get()), pcm: window(&pcm), candidates })
    }

    #[napi]
    pub fn dispose(&mut self) {
        let _ = guarded(|| {
            self.0.dispose();
            Ok(())
        });
    }
}
