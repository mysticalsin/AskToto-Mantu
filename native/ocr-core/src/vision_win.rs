//! Windows.Media.Ocr. One language pack, the user's profile languages. No model download.

use std::sync::Once;

use crate::vision::Line;

#[link(name = "runtimeobject")]
extern "system" {
    fn RoInitialize(init_type: i32) -> i32;
}

/// Ensure the dedicated `metis-ocr` worker thread has initialized the WinRT MTA before calling
/// `Windows.Media.Ocr` APIs. `RO_INIT_MULTITHREADED = 1`; S_OK, S_FALSE, and RPC_E_CHANGED_MODE
/// are all safe outcomes on a thread that already joined an apartment.
fn ensure_winrt_mta() {
    static INIT: Once = Once::new();
    INIT.call_once(|| unsafe {
        let _ = RoInitialize(1);
    });
}

pub fn recognize(bgra: &[u8], width: u32, height: u32) -> Result<Vec<Line>, &'static str> {
    let need = (width as usize).saturating_mul(height as usize).saturating_mul(4);
    if bgra.len() < need || width == 0 || height == 0 {
        return Err("bad-buffer");
    }
    ensure_winrt_mta();
    let engine = windows::Media::Ocr::OcrEngine::TryCreateFromUserProfileLanguages().map_err(|_| "vision-failed")?;
    let writer = windows::Storage::Streams::DataWriter::new().map_err(|_| "vision-failed")?;
    writer.WriteBytes(bgra).map_err(|_| "vision-failed")?;
    let buffer = writer.DetachBuffer().map_err(|_| "vision-failed")?;
    let bitmap = windows::Graphics::Imaging::SoftwareBitmap::CreateCopyFromBuffer(
        &buffer,
        windows::Graphics::Imaging::BitmapPixelFormat::Bgra8,
        width as i32,
        height as i32,
    )
    .map_err(|_| "vision-failed")?;
    let result = engine
        .RecognizeAsync(&bitmap)
        .map_err(|_| "vision-failed")?
        .get()
        .map_err(|_| "vision-failed")?;
    let lines = result.Lines().map_err(|_| "vision-failed")?;
    let mut out = Vec::new();
    for line in lines {
        let text = line.Text().map_err(|_| "vision-failed")?.to_string();
        if text.trim().is_empty() {
            continue;
        }
        let words = line.Words().map_err(|_| "vision-failed")?;
        let mut min_x = f32::MAX;
        let mut min_y = f32::MAX;
        let mut max_x = 0f32;
        let mut max_y = 0f32;
        let mut any = false;
        for word in words {
            let rect = word.BoundingRect().map_err(|_| "vision-failed")?;
            min_x = min_x.min(rect.X);
            min_y = min_y.min(rect.Y);
            max_x = max_x.max(rect.X + rect.Width);
            max_y = max_y.max(rect.Y + rect.Height);
            any = true;
        }
        if !any {
            continue;
        }
        out.push(Line {
            text,
            x: min_x as f64,
            y: min_y as f64,
            w: (max_x - min_x) as f64,
            h: (max_y - min_y) as f64,
            confidence: 1.0,
        });
    }
    Ok(out)
}
