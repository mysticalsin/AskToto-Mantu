//! Frame read: tile plan, cache, then one recognition of the prepared buffer.

#[cfg(test)]
use std::collections::VecDeque;

use crate::cache::Cache;
use crate::preprocess::{blit, contrast, downscale, fit, Fit, Scratch, ACCURATE_EDGE, FAST_EDGE};
use crate::tile::{self, Plan, Rect, TILES};
use crate::vision::{self, Line};

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Fast,
    Accurate,
}

pub struct ReadOut {
    pub ok: bool,
    pub code: &'static str,
    pub width: u32,
    pub height: u32,
    pub lines: Vec<Line>,
    pub cache: &'static str,
}

pub struct Engine {
    scratch: Scratch,
    cache: Cache<Vec<Line>>,
    prev: Vec<u64>,
    prev_lines: Vec<Line>,
    prev_w: u32,
    prev_h: u32,
    /// Test double. Production reads always call the on-device recognizer.
    #[cfg(test)]
    pending: VecDeque<Vec<Line>>,
}

impl Engine {
    pub fn new() -> Self {
        Self {
            scratch: Scratch::new(),
            cache: Cache::new(32),
            prev: Vec::new(),
            prev_lines: Vec::new(),
            prev_w: 0,
            prev_h: 0,
            #[cfg(test)]
            pending: VecDeque::new(),
        }
    }

    /// A queued test result replaces one recognizer call. An empty queue uses the real engine.
    fn scripted(&mut self) -> Option<Vec<Line>> {
        #[cfg(test)]
        {
            self.pending.pop_front()
        }
        #[cfg(not(test))]
        {
            None
        }
    }

    pub fn buffer_bytes(&self) -> u32 {
        self.scratch.bytes()
    }

    pub fn read(&mut self, pixels: &[u8], width: u32, height: u32, mode: Mode) -> ReadOut {
        let need = (width as usize).saturating_mul(height as usize).saturating_mul(4);
        if width == 0 || height == 0 || pixels.len() < need {
            return fail("bad-buffer");
        }
        let max_edge = if mode == Mode::Accurate { ACCURATE_EDGE } else { FAST_EDGE };
        let hashes = tile::hashes(pixels, width, height);
        let same_frame =
            hashes.len() == TILES && self.prev.len() == TILES && self.prev_w == width && self.prev_h == height;
        if mode == Mode::Fast && same_frame {
            let planned = tile::plan(&self.prev, &hashes, width, height);
            if planned.kind == "reuse" {
                return ok(width, height, self.prev_lines.clone(), "hit");
            }
            if planned.kind == "crop" {
                return self.read_crop(pixels, width, height, mode, max_edge, &hashes, planned);
            }
        }
        self.read_full(pixels, width, height, mode, max_edge, &hashes)
    }

    fn read_crop(
        &mut self,
        pixels: &[u8],
        width: u32,
        height: u32,
        mode: Mode,
        max_edge: u32,
        hashes: &[u64],
        planned: Plan,
    ) -> ReadOut {
        let fitted = fit(width, height, max_edge);
        downscale(pixels, width, height, fitted, &mut self.scratch.bgra);
        let scaled_len = (fitted.width as usize) * (fitted.height as usize) * 4;
        let rect = scale_rect(planned.rect, width, height, fitted);
        let key = crop_key(&self.scratch.bgra[..scaled_len], fitted.width, rect);
        // The key is the crop's pixels only. Store that crop's lines, then merge them with the
        // lines that still sit outside this rect. A stored full frame would resurrect old text.
        let hit = self.cache.get(key).cloned();
        let from_cache = hit.is_some();
        let local = if let Some(lines) = hit {
            lines
        } else {
            let lines = match self.recognize_rect(fitted, rect, mode) {
                Ok(lines) => lines,
                Err(code) => return fail(code),
            };
            if lines.is_empty() {
                return self.read_full(pixels, width, height, mode, max_edge, hashes);
            }
            self.cache.put(key, lines.clone());
            lines
        };
        let mapped = map_lines(local, fitted, Some(rect));
        let merged = merge_outside(&self.prev_lines, &mapped, planned.rect);
        self.remember(hashes, width, height, merged.clone());
        ok(width, height, merged, if from_cache { "hit" } else { "tiles" })
    }

    fn read_full(
        &mut self,
        pixels: &[u8],
        width: u32,
        height: u32,
        mode: Mode,
        max_edge: u32,
        hashes: &[u64],
    ) -> ReadOut {
        let key = frame_key(hashes, width, height, mode);
        if let Some(lines) = self.cache.get(key) {
            let cached = lines.clone();
            self.remember(hashes, width, height, cached.clone());
            return ok(width, height, cached, "hit");
        }
        let fitted = fit(width, height, max_edge);
        downscale(pixels, width, height, fitted, &mut self.scratch.bgra);
        let len = (fitted.width as usize) * (fitted.height as usize) * 4;
        // Skip global linear contrast stretch on Accurate mode: Apple Vision's neural recognizer reads
        // low-contrast dark-mode and anti-aliased thin glyphs more reliably from unclipped pixel values.
        if mode == Mode::Fast {
            contrast(&mut self.scratch.bgra[..len], &mut self.scratch.samples);
        }
        let recognized = self.recognize_plane(Plane::Full, fitted.width, fitted.height, len, mode);
        let lines = match recognized {
            Ok(lines) => lines,
            Err(code) => return fail(code),
        };
        let mapped = map_lines(lines, fitted, None);
        self.cache.put(key, mapped.clone());
        self.remember(hashes, width, height, mapped.clone());
        ok(width, height, mapped, "full")
    }

    fn recognize_rect(&mut self, fitted: Fit, rect: Rect, mode: Mode) -> Result<Vec<Line>, &'static str> {
        let len = (fitted.width as usize) * (fitted.height as usize) * 4;
        blit(&self.scratch.bgra[..len], fitted.width, rect.x, rect.y, rect.w, rect.h, &mut self.scratch.crop);
        let bytes = (rect.w as usize) * (rect.h as usize) * 4;
        contrast(&mut self.scratch.crop[..bytes], &mut self.scratch.samples);
        self.recognize_plane(Plane::Crop, rect.w, rect.h, bytes, mode)
    }

    fn recognize_plane(
        &mut self,
        plane: Plane,
        width: u32,
        height: u32,
        len: usize,
        mode: Mode,
    ) -> Result<Vec<Line>, &'static str> {
        if let Some(lines) = self.scripted() {
            return Ok(lines);
        }
        let mut rgba = std::mem::take(&mut self.scratch.rgba);
        let mut png = std::mem::take(&mut self.scratch.png);
        let recognized = {
            let bgra = match plane {
                Plane::Full => &self.scratch.bgra[..len],
                Plane::Crop => &self.scratch.crop[..len],
            };
            vision::recognize(bgra, width, height, mode == Mode::Accurate, &mut rgba, &mut png)
        };
        self.scratch.rgba = rgba;
        self.scratch.png = png;
        recognized
    }

    fn remember(&mut self, hashes: &[u64], width: u32, height: u32, lines: Vec<Line>) {
        self.prev = hashes.to_vec();
        self.prev_w = width;
        self.prev_h = height;
        self.prev_lines = lines;
    }
}

enum Plane {
    Full,
    Crop,
}

fn ok(width: u32, height: u32, lines: Vec<Line>, cache: &'static str) -> ReadOut {
    ReadOut { ok: true, code: "", width, height, lines, cache }
}

fn fail(code: &'static str) -> ReadOut {
    ReadOut { ok: false, code, width: 0, height: 0, lines: Vec::new(), cache: "full" }
}

fn frame_key(hashes: &[u64], width: u32, height: u32, mode: Mode) -> u64 {
    let mut hash = tile::mix(hashes);
    let mode_bit = if mode == Mode::Accurate { 1 } else { 0 };
    // Domain 1 keeps a full-frame key from colliding with a crop key.
    hash = tile::mix(&[hash, width as u64, height as u64, mode_bit, 1]);
    hash
}

fn crop_key(bgra: &[u8], width: u32, rect: Rect) -> u64 {
    let mut hash = tile::FNV_OFFSET;
    for row in 0..rect.h {
        let from = crate::preprocess::byte_offset(rect.x, rect.y + row, width);
        let bytes = (rect.w as usize) * 4;
        for byte in &bgra[from..from + bytes] {
            hash = tile::fnv_byte(hash, *byte);
        }
    }
    // Domain 2 keeps a crop key from colliding with a full-frame key.
    tile::mix(&[hash, rect.x as u64, rect.y as u64, rect.w as u64, rect.h as u64, 2])
}

fn scale_rect(rect: Rect, width: u32, height: u32, fitted: Fit) -> Rect {
    if fitted.width == width && fitted.height == height {
        return rect;
    }
    let x = ((rect.x as f64) * fitted.scale_x).floor() as u32;
    let y = ((rect.y as f64) * fitted.scale_y).floor() as u32;
    let mut w = ((rect.w as f64) * fitted.scale_x).ceil().max(1.0) as u32;
    let mut h = ((rect.h as f64) * fitted.scale_y).ceil().max(1.0) as u32;
    if x >= fitted.width || y >= fitted.height {
        return Rect { x: 0, y: 0, w: fitted.width.max(1), h: fitted.height.max(1) };
    }
    w = w.min(fitted.width - x);
    h = h.min(fitted.height - y);
    Rect { x, y, w, h }
}

fn map_lines(lines: Vec<Line>, fitted: Fit, crop: Option<Rect>) -> Vec<Line> {
    let (ox, oy) = crop.map(|rect| (rect.x as f64, rect.y as f64)).unwrap_or((0.0, 0.0));
    lines
        .into_iter()
        .map(|line| Line {
            x: (ox + line.x) / fitted.scale_x,
            y: (oy + line.y) / fitted.scale_y,
            w: line.w / fitted.scale_x,
            h: line.h / fitted.scale_y,
            ..line
        })
        .collect()
}

fn merge_outside(previous: &[Line], incoming: &[Line], rect: Rect) -> Vec<Line> {
    let mut merged = Vec::with_capacity(previous.len() + incoming.len());
    for line in previous {
        if !hits(line, rect) {
            merged.push(line.clone());
        }
    }
    merged.extend(incoming.iter().cloned());
    merged
}

fn hits(line: &Line, rect: Rect) -> bool {
    let x1 = line.x + line.w;
    let y1 = line.y + line.h;
    let rx1 = rect.x as f64 + rect.w as f64;
    let ry1 = rect.y as f64 + rect.h as f64;
    line.x < rx1 && x1 > rect.x as f64 && line.y < ry1 && y1 > rect.y as f64
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_empty_crop_recognition_falls_through_to_a_full_read() {
        let mut engine = Engine::new();
        let width = 80u32;
        let height = 80u32;
        let mut frame = vec![0u8; (width * height * 4) as usize];
        engine.pending.push_back(vec![sample("Left", 0.0, 40.0), sample("Right", 60.0, 60.0)]);
        assert_eq!(engine.read(&frame, width, height, Mode::Fast).cache, "full");
        paint(&mut frame, width, 0, 255);
        engine.pending.push_back(vec![]);
        engine.pending.push_back(vec![sample("Left", 0.0, 40.0), sample("Stay", 60.0, 60.0)]);
        let read = engine.read(&frame, width, height, Mode::Fast);
        let names = texts(&read);
        assert_eq!(read.cache, "full", "{names:?}");
        assert!(names.contains(&"Left"), "{names:?}");
        assert!(names.contains(&"Stay"), "{names:?}");
    }

    fn sample(text: &str, x: f64, y: f64) -> Line {
        Line { text: text.into(), x, y, w: 8.0, h: 8.0, confidence: 1.0 }
    }

    fn paint(pixels: &mut [u8], width: u32, index: usize, value: u8) {
        let col = (index % 8) as u32;
        let row = (index / 8) as u32;
        let x = col * (width / 8);
        let y = row * (width / 8);
        let at = ((y as usize) * (width as usize) + (x as usize)) * 4;
        pixels[at] = value;
        pixels[at + 1] = value;
        pixels[at + 2] = value;
        pixels[at + 3] = 255;
    }

    fn texts(read: &ReadOut) -> Vec<&str> {
        read.lines.iter().map(|line| line.text.as_str()).collect()
    }

    #[test]
    fn a_crop_cache_hit_keeps_lines_outside_the_changed_tiles() {
        let mut engine = Engine::new();
        let width = 80u32;
        let height = 80u32;
        let mut frame = vec![0u8; (width * height * 4) as usize];
        engine.pending.push_back(vec![sample("Left", 0.0, 40.0), sample("Right", 60.0, 60.0)]);
        let first = engine.read(&frame, width, height, Mode::Fast);
        assert_eq!(first.cache, "full");

        paint(&mut frame, width, 0, 255);
        engine.pending.push_back(vec![sample("Crop", 1.0, 1.0)]);
        let cropped = engine.read(&frame, width, height, Mode::Fast);
        assert_eq!(cropped.cache, "tiles");
        assert!(texts(&cropped).contains(&"Left"));

        let mut wide = frame.clone();
        paint(&mut wide, width, 0, 128);
        for index in 10..64 {
            paint(&mut wide, width, index, 64);
        }
        engine.pending.push_back(vec![sample("Gone", 0.0, 40.0), sample("Right", 60.0, 60.0)]);
        let replaced = engine.read(&wide, width, height, Mode::Fast);
        assert_eq!(replaced.cache, "full");

        let mut restored = wide;
        paint(&mut restored, width, 0, 255);
        let hit = engine.read(&restored, width, height, Mode::Fast);
        let names = texts(&hit);
        assert_eq!(hit.cache, "hit", "{names:?}");
        assert!(names.contains(&"Gone"), "{names:?}");
        assert!(names.contains(&"Crop"), "{names:?}");
        assert!(!names.contains(&"Left"), "{names:?}");
    }

    fn poke(pixels: &mut [u8], width: u32, height: u32, index: usize, value: u8) {
        let col = (index % 8) as u32;
        let row = (index / 8) as u32;
        let x = col * (width / 8);
        let y = row * (height / 8);
        if x >= width || y >= height {
            return;
        }
        let at = ((y as usize) * (width as usize) + (x as usize)) * 4;
        pixels[at] = value;
        pixels[at + 1] = value;
        pixels[at + 2] = value;
        pixels[at + 3] = 255;
    }

    #[test]
    fn a_1440p_band_is_cached_as_tiles_and_every_tile_is_a_full_read() {
        let mut engine = Engine::new();
        let width = 2560u32;
        let height = 1440u32;
        let mut frame = vec![255u8; (width * height * 4) as usize];
        engine.pending.push_back(vec![sample("Keep", 10.0, 10.0)]);
        assert_eq!(engine.read(&frame, width, height, Mode::Fast).cache, "full");

        for y in 200..280 {
            let row = (y * width * 4) as usize;
            for byte in frame[row..row + (width as usize) * 4].iter_mut().step_by(4) {
                *byte = 0;
            }
        }
        engine.pending.push_back(vec![sample("Band", 10.0, 200.0)]);
        let band = engine.read(&frame, width, height, Mode::Fast);
        assert_eq!(band.cache, "tiles", "{:?}", texts(&band));

        let mut wide = frame.clone();
        for index in 0..64 {
            poke(&mut wide, width, height, index, 128);
        }
        engine.pending.push_back(vec![sample("All", 10.0, 10.0)]);
        assert_eq!(engine.read(&wide, width, height, Mode::Fast).cache, "full");
    }
}
