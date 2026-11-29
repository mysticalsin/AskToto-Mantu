//! On-device recognition. The macOS and Windows engines are chosen at compile time.

#[derive(Clone, Debug)]
pub struct Line {
    pub text: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub confidence: f64,
}

pub fn recognize(
    bgra: &[u8],
    width: u32,
    height: u32,
    accurate: bool,
    rgba: &mut Vec<u8>,
    png: &mut Vec<u8>,
) -> Result<Vec<Line>, &'static str> {
    #[cfg(target_os = "macos")]
    {
        return crate::vision_mac::recognize(bgra, width, height, accurate, rgba, png);
    }
    #[cfg(target_os = "windows")]
    {
        let _ = (accurate, rgba, png);
        return crate::vision_win::recognize(bgra, width, height);
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (bgra, width, height, accurate, rgba, png);
        Err("platform")
    }
}

pub fn engine_kind() -> &'static str {
    if cfg!(target_os = "macos") {
        "vision"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else {
        "none"
    }
}
