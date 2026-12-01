//! Downscale and contrast into buffers that grow once, then stay put.

/// Fast background pass stays at 1280 px for ultra-low idle CPU; interactive/escalated Accurate neural
/// pass runs at 1920 px so 10-11pt Retina/4K UI text (dark IDEs, Excel, Slack, slides) reads crisply.
pub const FAST_EDGE: u32 = 1280;
pub const ACCURATE_EDGE: u32 = 1920;

#[derive(Clone, Copy)]
pub struct Fit {
    pub width: u32,
    pub height: u32,
    pub scale_x: f64,
    pub scale_y: f64,
}

pub struct Scratch {
    pub bgra: Vec<u8>,
    pub crop: Vec<u8>,
    pub rgba: Vec<u8>,
    pub png: Vec<u8>,
    pub samples: Vec<u8>,
}

impl Scratch {
    pub fn new() -> Self {
        Self {
            bgra: Vec::new(),
            crop: Vec::new(),
            rgba: Vec::new(),
            png: Vec::new(),
            samples: Vec::new(),
        }
    }

    pub fn bytes(&self) -> u32 {
        let total = self.bgra.capacity()
            + self.crop.capacity()
            + self.rgba.capacity()
            + self.png.capacity()
            + self.samples.capacity();
        u32::try_from(total).unwrap_or(u32::MAX)
    }
}

pub fn fit(width: u32, height: u32, max_edge: u32) -> Fit {
    let edge = width.max(height);
    if edge <= max_edge || edge == 0 {
        return Fit { width, height, scale_x: 1.0, scale_y: 1.0 };
    }
    let scale = max_edge as f64 / edge as f64;
    let dw = ((width as f64) * scale).round().max(1.0) as u32;
    let dh = ((height as f64) * scale).round().max(1.0) as u32;
    Fit { width: dw, height: dh, scale_x: dw as f64 / width as f64, scale_y: dh as f64 / height as f64 }
}

fn grow(buf: &mut Vec<u8>, len: usize) {
    if buf.len() < len {
        buf.resize(len, 0);
    }
}

/// Box-filter `src` into `dst`, which is not shrunk when a later frame is smaller.
pub fn downscale(src: &[u8], width: u32, height: u32, fitted: Fit, dst: &mut Vec<u8>) {
    let len = (fitted.width as usize) * (fitted.height as usize) * 4;
    grow(dst, len);
    if fitted.width == width && fitted.height == height {
        dst[..len].copy_from_slice(&src[..len]);
        return;
    }
    for y in 0..fitted.height {
        let y0 = (y as usize * height as usize) / fitted.height as usize;
        let y1 = (((y as usize + 1) * height as usize) / fitted.height as usize).max(y0 + 1).min(height as usize);
        for x in 0..fitted.width {
            let x0 = (x as usize * width as usize) / fitted.width as usize;
            let x1 = (((x as usize + 1) * width as usize) / fitted.width as usize).max(x0 + 1).min(width as usize);
            let mut sums = [0u32; 4];
            let mut count = 0u32;
            for sy in y0..y1 {
                for sx in x0..x1 {
                    let at = (sy * width as usize + sx) * 4;
                    for channel in 0..4 {
                        sums[channel] += src[at + channel] as u32;
                    }
                    count += 1;
                }
            }
            let at = (y as usize * fitted.width as usize + x as usize) * 4;
            for channel in 0..4 {
                dst[at + channel] = (sums[channel] / count.max(1)) as u8;
            }
        }
    }
}

/// Stretch the sampled luma range so dim UI text separates from its background.
pub fn contrast(bgra: &mut [u8], samples: &mut Vec<u8>) {
    samples.clear();
    let pixels = bgra.len() / 4;
    if pixels < 2 {
        return;
    }
    let step = (pixels / 4096).max(1);
    for index in (0..pixels).step_by(step) {
        let at = index * 4;
        let b = bgra[at] as u32;
        let g = bgra[at + 1] as u32;
        let r = bgra[at + 2] as u32;
        samples.push(((r * 54 + g * 183 + b * 19) >> 8) as u8);
    }
    if samples.len() < 2 {
        return;
    }
    samples.sort_unstable();
    let lo = samples[samples.len() / 20] as i32;
    let hi_index = samples.len() - 1 - samples.len() / 20;
    let hi = samples[hi_index] as i32;
    if hi - lo < 24 {
        return;
    }
    let span = hi - lo;
    for pixel in bgra.chunks_exact_mut(4) {
        for channel in 0..3 {
            let stretched = (pixel[channel] as i32 - lo) * 255 / span;
            pixel[channel] = stretched.clamp(0, 255) as u8;
        }
    }
}

pub fn byte_offset(x: u32, y: u32, width: u32) -> usize {
    ((y as usize) * (width as usize) + (x as usize)) * 4
}

pub fn blit(src: &[u8], width: u32, rect_x: u32, rect_y: u32, rect_w: u32, rect_h: u32, dst: &mut Vec<u8>) {
    let len = (rect_w as usize) * (rect_h as usize) * 4;
    grow(dst, len);
    for row in 0..rect_h {
        let from = byte_offset(rect_x, rect_y + row, width);
        let to = (row as usize) * (rect_w as usize) * 4;
        let bytes = (rect_w as usize) * 4;
        dst[to..to + bytes].copy_from_slice(&src[from..from + bytes]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scratch_does_not_grow_on_a_second_frame_of_the_same_size() {
        let pixels = vec![20u8; 32 * 24 * 4];
        let mut scratch = Scratch::new();
        let fitted = fit(32, 24, FAST_EDGE);
        let len = (fitted.width as usize) * (fitted.height as usize) * 4;
        downscale(&pixels, 32, 24, fitted, &mut scratch.bgra);
        contrast(&mut scratch.bgra[..len], &mut scratch.samples);
        let bytes = scratch.bytes();
        downscale(&pixels, 32, 24, fitted, &mut scratch.bgra);
        contrast(&mut scratch.bgra[..len], &mut scratch.samples);
        assert_eq!(scratch.bytes(), bytes);
    }

    #[test]
    fn byte_offset_matches_the_bgra_stride() {
        assert_eq!(byte_offset(0, 0, 10), 0);
        assert_eq!(byte_offset(1, 2, 10), 84);
    }

    #[test]
    fn contrast_spreads_a_narrow_range() {
        let mut pixels = vec![30u8; 64 * 4];
        for pixel in pixels.chunks_exact_mut(4).take(8) {
            pixel[0] = 180;
            pixel[1] = 180;
            pixel[2] = 180;
        }
        let mut samples = Vec::new();
        contrast(&mut pixels, &mut samples);
        assert!(pixels.iter().any(|value| *value == 0 || *value == 255));
    }
}
