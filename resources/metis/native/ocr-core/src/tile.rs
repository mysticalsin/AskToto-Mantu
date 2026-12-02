//! Tile grid for changed-region OCR. Hashes are content-free.

pub const GRID: usize = 8;
pub const TILES: usize = GRID * GRID;
pub const FULL_PERCENT: usize = 85;

pub const FNV_OFFSET: u64 = 14695981039346656037;
const FNV_PRIME: u64 = 1099511628211;
const SAMPLES: u32 = 16;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rect {
    pub x: u32,
    pub y: u32,
    pub w: u32,
    pub h: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Plan {
    pub kind: &'static str,
    pub tiles: Vec<u32>,
    pub rect: Rect,
}

pub fn fnv_byte(mut hash: u64, byte: u8) -> u64 {
    hash ^= byte as u64;
    hash.wrapping_mul(FNV_PRIME)
}

pub fn mix(parts: &[u64]) -> u64 {
    let mut hash = FNV_OFFSET;
    for part in parts {
        for byte in part.to_le_bytes() {
            hash = fnv_byte(hash, byte);
        }
    }
    hash
}

pub fn hex(hash: u64) -> String {
    format!("{hash:016x}")
}

fn tile_origin(index: usize, width: u32, height: u32) -> Rect {
    let col = (index % GRID) as u32;
    let row = (index / GRID) as u32;
    let tile_w = width / GRID as u32;
    let tile_h = height / GRID as u32;
    let x = col * tile_w;
    let y = row * tile_h;
    let w = if col + 1 == GRID as u32 { width - x } else { tile_w.max(1) };
    let h = if row + 1 == GRID as u32 { height - y } else { tile_h.max(1) };
    Rect { x, y, w, h }
}

/// FNV of a 16 by 16 luma sample in each tile. A short buffer yields no hashes.
pub fn hashes(pixels: &[u8], width: u32, height: u32) -> Vec<u64> {
    let need = (width as usize).saturating_mul(height as usize).saturating_mul(4);
    if width < GRID as u32 || height < GRID as u32 || pixels.len() < need {
        return Vec::new();
    }
    let mut out = Vec::with_capacity(TILES);
    for index in 0..TILES {
        let tile = tile_origin(index, width, height);
        let mut hash = FNV_OFFSET;
        for sy in 0..SAMPLES {
            for sx in 0..SAMPLES {
                let x = tile.x + (sx * tile.w) / SAMPLES;
                let y = tile.y + (sy * tile.h) / SAMPLES;
                let at = ((y as usize) * (width as usize) + (x as usize)) * 4;
                let b = pixels[at] as u32;
                let g = pixels[at + 1] as u32;
                let r = pixels[at + 2] as u32;
                let luma = ((r * 54 + g * 183 + b * 19) >> 8) as u8;
                hash = fnv_byte(hash, luma);
            }
        }
        out.push(hash);
    }
    out
}

pub fn diff<T: PartialEq>(previous: &[T], next: &[T]) -> Option<Vec<usize>> {
    if previous.len() != TILES || next.len() != TILES {
        return None;
    }
    Some((0..TILES).filter(|index| previous[*index] != next[*index]).collect())
}

pub fn plan<T: PartialEq>(previous: &[T], next: &[T], width: u32, height: u32) -> Plan {
    let Some(changed) = diff(previous, next) else {
        return full_plan();
    };
    if changed.is_empty() {
        return Plan { kind: "reuse", tiles: Vec::new(), rect: Rect { x: 0, y: 0, w: 0, h: 0 } };
    }
    if changed.len() * 100 > FULL_PERCENT * TILES || width < GRID as u32 || height < GRID as u32 {
        return full_plan();
    }
    let rect = crop_rect(&changed, width, height);
    let area = (rect.w as u64).saturating_mul(rect.h as u64);
    let full = (width as u64).saturating_mul(height as u64);
    if full == 0 || area * 100 > full * FULL_PERCENT as u64 {
        return full_plan();
    }
    Plan {
        kind: "crop",
        tiles: changed.iter().map(|index| *index as u32).collect(),
        rect,
    }
}

fn full_plan() -> Plan {
    Plan { kind: "full", tiles: Vec::new(), rect: Rect { x: 0, y: 0, w: 0, h: 0 } }
}

fn crop_rect(indexes: &[usize], width: u32, height: u32) -> Rect {
    let mut min_c = GRID;
    let mut max_c = 0usize;
    let mut min_r = GRID;
    let mut max_r = 0usize;
    for index in indexes {
        let col = index % GRID;
        let row = index / GRID;
        min_c = min_c.min(col);
        max_c = max_c.max(col);
        min_r = min_r.min(row);
        max_r = max_r.max(row);
    }
    let c0 = min_c.saturating_sub(1);
    let r0 = min_r.saturating_sub(1);
    let c1 = (max_c + 1).min(GRID - 1);
    let r1 = (max_r + 1).min(GRID - 1);
    let start = tile_origin(r0 * GRID + c0, width, height);
    let end = tile_origin(r1 * GRID + c1, width, height);
    Rect { x: start.x, y: start.y, w: end.x + end.w - start.x, h: end.y + end.h - start.y }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_sampled_pixel_changes_one_tile() {
        let mut pixels = vec![255u8; 80 * 80 * 4];
        let first = hashes(&pixels, 80, 80);
        assert_eq!(first.len(), TILES);
        pixels[0] = 0;
        let second = hashes(&pixels, 80, 80);
        let changed = diff(&first, &second).unwrap();
        assert_eq!(changed, vec![0]);
    }

    #[test]
    fn plan_reuses_crops_and_falls_back_to_full() {
        let same = vec!["aa"; TILES];
        assert_eq!(plan(&same, &same, 80, 80).kind, "reuse");
        let mut one = same.clone();
        one[0] = "bb";
        let crop = plan(&same, &one, 80, 80);
        assert_eq!(crop.kind, "crop");
        assert_eq!(crop.tiles, vec![0]);
        assert!(crop.rect.w < 80 && crop.rect.h < 80);
        let baseline: Vec<String> = vec!["aa".into(); TILES];
        let mut many = baseline.clone();
        for index in 0..60 {
            many[index] = format!("c{index}");
        }
        assert_eq!(plan(&baseline, &many, 80, 80).kind, "full");
        assert_eq!(plan(&["aa"], &["bb"], 8, 8).kind, "full");
    }

    #[test]
    fn a_full_width_band_on_1440p_stays_a_crop() {
        let same = vec!["aa"; TILES];
        let mut band = same.clone();
        for index in 8..16 {
            band[index] = "row";
        }
        let crop = plan(&same, &band, 2560, 1440);
        assert_eq!(crop.kind, "crop");
        assert_eq!(crop.rect.w, 2560);
        assert_eq!(crop.rect.h, 540);
        assert!(crop.rect.h < 1440);
        let mut every = same.clone();
        for index in 0..TILES {
            every[index] = "zz";
        }
        assert_eq!(plan(&same, &every, 2560, 1440).kind, "full");
    }

    #[test]
    fn short_buffer_has_no_hashes() {
        assert!(hashes(&[], 0, 0).is_empty());
        assert!(hashes(&[0, 1, 2, 3, 4, 5, 6, 7], 4, 4).is_empty());
    }
}
