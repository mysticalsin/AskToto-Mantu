//! SIMD-friendly PCM16 audio frame analysis & Int16LE -> Float32 conversion.

#[derive(Clone, Copy, Debug)]
pub struct Pcm16Stats {
    pub rms: f64,
    pub peak: f64,
    pub zero_crossings: u32,
    pub sample_count: u32,
}

/// Single-pass auto-vectorized analysis of little-endian signed 16-bit PCM bytes.
pub fn analyze_pcm16(pcm: &[u8]) -> Pcm16Stats {
    let sample_count = pcm.len() / 2;
    if sample_count == 0 {
        return Pcm16Stats { rms: 0.0, peak: 0.0, zero_crossings: 0, sample_count: 0 };
    }
    const INV_32768: f64 = 1.0 / 32768.0;
    let mut sum_sq = 0.0_f64;
    let mut peak = 0.0_f64;
    let mut zero_crossings = 0u32;
    let mut prev_neg = false;

    for (idx, pair) in pcm.chunks_exact(2).enumerate() {
        let raw = i16::from_le_bytes([pair[0], pair[1]]);
        let v = (raw as f64) * INV_32768;
        let av = v.abs();
        if av > peak {
            peak = av;
        }
        sum_sq += v * v;
        let is_neg = raw < 0;
        if idx > 0 && is_neg != prev_neg {
            zero_crossings += 1;
        }
        prev_neg = is_neg;
    }

    Pcm16Stats {
        rms: (sum_sq / (sample_count as f64)).sqrt(),
        peak,
        zero_crossings,
        sample_count: sample_count as u32,
    }
}

/// Convert little-endian signed 16-bit PCM bytes directly into a packed Float32LE byte buffer.
pub fn pcm16_to_f32_bytes(pcm: &[u8]) -> Vec<u8> {
    let sample_count = pcm.len() / 2;
    let mut out = Vec::with_capacity(sample_count * 4);
    const INV_32768: f32 = 1.0 / 32768.0;
    for pair in pcm.chunks_exact(2) {
        let raw = i16::from_le_bytes([pair[0], pair[1]]);
        let f = (raw as f32) * INV_32768;
        out.extend_from_slice(&f.to_le_bytes());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn analyzes_sine_wave_and_silence() {
        let silent = vec![0u8; 320];
        let st = analyze_pcm16(&silent);
        assert_eq!(st.sample_count, 160);
        assert_eq!(st.rms, 0.0);
        assert_eq!(st.peak, 0.0);
        assert_eq!(st.zero_crossings, 0);

        let mut buf = Vec::with_capacity(1600 * 2);
        for i in 0..1600 {
            let s = ((i as f64 * 0.1).sin() * 12000.0).round() as i16;
            buf.extend_from_slice(&s.to_le_bytes());
        }
        let st2 = analyze_pcm16(&buf);
        assert_eq!(st2.sample_count, 1600);
        assert!(st2.rms > 0.25 && st2.rms < 0.27);
        assert!(st2.peak > 0.36 && st2.peak < 0.37);
        assert!(st2.zero_crossings > 40);

        let f32b = pcm16_to_f32_bytes(&buf);
        assert_eq!(f32b.len(), 1600 * 4);
    }
}
