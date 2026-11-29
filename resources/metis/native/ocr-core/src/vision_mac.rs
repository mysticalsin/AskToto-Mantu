//! Apple Vision text recognition. Language correction stays on. Languages are English and French.

use objc2::rc::{autoreleasepool, Retained};
use objc2::runtime::AnyObject;
use objc2::AnyThread;
use objc2_foundation::{NSArray, NSData, NSDictionary, NSString};
use objc2_vision::{
    VNDetectedObjectObservation, VNImageOption, VNImageRequestHandler, VNRecognizeTextRequest, VNRecognizedText,
    VNRequest, VNRequestTextRecognitionLevel,
};

use crate::vision::Line;

pub fn recognize(
    bgra: &[u8],
    width: u32,
    height: u32,
    accurate: bool,
    rgba: &mut Vec<u8>,
    png: &mut Vec<u8>,
) -> Result<Vec<Line>, &'static str> {
    encode_png(bgra, width, height, rgba, png)?;
    autoreleasepool(|_| recognize_png(png, width, height, accurate))
}

fn recognize_png(png: &[u8], width: u32, height: u32, accurate: bool) -> Result<Vec<Line>, &'static str> {
    let data = NSData::with_bytes(png);
    let options = NSDictionary::<VNImageOption, AnyObject>::new();
    let handler = VNImageRequestHandler::initWithData_options(VNImageRequestHandler::alloc(), &data, &options);
    let request = VNRecognizeTextRequest::new();
    let level = if accurate {
        VNRequestTextRecognitionLevel::Accurate
    } else {
        VNRequestTextRecognitionLevel::Fast
    };
    request.setRecognitionLevel(level);
    // usesLanguageCorrection stays on for both the fast and the accurate pass.
    request.setUsesLanguageCorrection(true);
    let english = NSString::from_str("en-US");
    let french = NSString::from_str("fr-FR");
    let languages = NSArray::from_slice(&[&*english, &*french]);
    request.setRecognitionLanguages(&languages);
    let as_request: Retained<VNRequest> = unsafe { Retained::cast_unchecked(request.clone()) };
    let requests = NSArray::from_retained_slice(&[as_request]);
    if handler.performRequests_error(&requests).is_err() {
        return Err("vision-failed");
    }
    let Some(observations) = request.results() else {
        return Ok(Vec::new());
    };
    let mut lines = Vec::new();
    for index in 0..observations.count() {
        let observation = observations.objectAtIndex(index);
        let rect = unsafe {
            let detected: Retained<VNDetectedObjectObservation> = Retained::cast_unchecked(observation.clone());
            detected.boundingBox()
        };
        let candidates = observation.topCandidates(1);
        if candidates.count() == 0 {
            continue;
        }
        let candidate = candidates.objectAtIndex(0);
        push_line(
            &mut lines,
            &candidate,
            rect.origin.x as f64,
            rect.origin.y as f64,
            rect.size.width as f64,
            rect.size.height as f64,
            width,
            height,
        );
    }
    Ok(lines)
}

fn push_line(
    lines: &mut Vec<Line>,
    candidate: &VNRecognizedText,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    width: u32,
    height: u32,
) {
    let text = candidate.string().to_string();
    if text.trim().is_empty() {
        return;
    }
    let pixel_h = h * height as f64;
    lines.push(Line {
        text,
        x: x * width as f64,
        y: (1.0 - y) * height as f64 - pixel_h,
        w: w * width as f64,
        h: pixel_h,
        confidence: candidate.confidence() as f64,
    });
}

fn encode_png(
    bgra: &[u8],
    width: u32,
    height: u32,
    rgba: &mut Vec<u8>,
    png: &mut Vec<u8>,
) -> Result<(), &'static str> {
    let count = (width as usize) * (height as usize);
    let len = count * 4;
    if bgra.len() < len || width == 0 || height == 0 {
        return Err("bad-buffer");
    }
    if rgba.len() < len {
        rgba.resize(len, 0);
    }
    for index in 0..count {
        rgba[index * 4] = bgra[index * 4 + 2];
        rgba[index * 4 + 1] = bgra[index * 4 + 1];
        rgba[index * 4 + 2] = bgra[index * 4];
        rgba[index * 4 + 3] = 255;
    }
    png.clear();
    let mut encoder = png::Encoder::new(&mut *png, width, height);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.set_compression(png::Compression::Fast);
    let mut writer = encoder.write_header().map_err(|_| "encode-failed")?;
    writer.write_image_data(&rgba[..len]).map_err(|_| "encode-failed")?;
    writer.finish().map_err(|_| "encode-failed")?;
    Ok(())
}
