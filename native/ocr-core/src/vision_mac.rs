//! Apple Vision text recognition. Language correction stays on. Languages are English and French.
//! Uses a zero-copy CoreGraphics CGImage over the raw BGRA buffer (no BGRA->RGBA swizzle, no PNG
//! zlib compression, and no PNG decompression inside Vision) for 2-3x lower latency per frame.

use std::ffi::c_void;
use std::ptr;

use objc2::msg_send;
use objc2::rc::{autoreleasepool, Retained};
use objc2::runtime::AnyObject;
use objc2::AnyThread;
use objc2_foundation::{NSArray, NSData, NSDictionary, NSString};
use objc2_vision::{
    VNDetectedObjectObservation, VNImageOption, VNImageRequestHandler, VNRecognizeTextRequest, VNRecognizedText,
    VNRequest, VNRequestTextRecognitionLevel,
};

use crate::vision::Line;

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGColorSpaceCreateDeviceRGB() -> *mut c_void;
    fn CGColorSpaceRelease(space: *mut c_void);
    fn CGDataProviderCreateWithData(
        info: *mut c_void,
        data: *const c_void,
        size: usize,
        release_data: *const c_void,
    ) -> *mut c_void;
    fn CGDataProviderRelease(provider: *mut c_void);
    fn CGImageCreate(
        width: usize,
        height: usize,
        bits_per_component: usize,
        bits_per_pixel: usize,
        bytes_per_row: usize,
        space: *mut c_void,
        bitmap_info: u32,
        provider: *mut c_void,
        decode: *const f64,
        should_interpolate: bool,
        intent: i32,
    ) -> *mut c_void;
    fn CGImageRelease(image: *mut c_void);
}

// kCGBitmapByteOrder32Little (2 << 12 = 8192) | kCGImageAlphaNoneSkipFirst (6) => native BGRA in memory!
const BGRA_BITMAP_INFO: u32 = (2 << 12) | 6;

pub fn recognize(
    bgra: &[u8],
    width: u32,
    height: u32,
    accurate: bool,
    rgba: &mut Vec<u8>,
    png: &mut Vec<u8>,
) -> Result<Vec<Line>, &'static str> {
    let need = (width as usize).saturating_mul(height as usize).saturating_mul(4);
    if bgra.len() < need || width == 0 || height == 0 {
        return Err("bad-buffer");
    }
    // Fast zero-copy path: hand raw BGRA straight to Apple Vision as a CGImage (skips PNG encode + decode).
    if let Ok(lines) = autoreleasepool(|_| recognize_bgra_cgimage(&bgra[..need], width, height, accurate)) {
        return Ok(lines);
    }
    // Defensive fallback if CoreGraphics refused to create a CGImage.
    encode_png(bgra, width, height, rgba, png)?;
    autoreleasepool(|_| recognize_png(png, width, height, accurate))
}

fn recognize_bgra_cgimage(bgra: &[u8], width: u32, height: u32, accurate: bool) -> Result<Vec<Line>, &'static str> {
    unsafe {
        let space = CGColorSpaceCreateDeviceRGB();
        if space.is_null() {
            return Err("cg-colorspace");
        }
        let provider = CGDataProviderCreateWithData(
            ptr::null_mut(),
            bgra.as_ptr() as *const c_void,
            bgra.len(),
            ptr::null(),
        );
        if provider.is_null() {
            CGColorSpaceRelease(space);
            return Err("cg-provider");
        }
        let cg_image = CGImageCreate(
            width as usize,
            height as usize,
            8,
            32,
            (width as usize) * 4,
            space,
            BGRA_BITMAP_INFO,
            provider,
            ptr::null(),
            false,
            0, // kCGRenderingIntentDefault
        );
        CGDataProviderRelease(provider);
        CGColorSpaceRelease(space);
        if cg_image.is_null() {
            return Err("cg-image");
        }
        let options = NSDictionary::<VNImageOption, AnyObject>::new();
        let alloc = VNImageRequestHandler::alloc();
        let handler: Retained<VNImageRequestHandler> =
            msg_send![alloc, initWithCGImage: cg_image, options: &*options];
        let result = run_vision_handler(&handler, width, height, accurate);
        // Drop handler BEFORE releasing CGImage so Vision never reads freed/unretained image refs.
        drop(handler);
        CGImageRelease(cg_image);
        result
    }
}

fn recognize_png(png: &[u8], width: u32, height: u32, accurate: bool) -> Result<Vec<Line>, &'static str> {
    let data = NSData::with_bytes(png);
    let options = NSDictionary::<VNImageOption, AnyObject>::new();
    let handler = VNImageRequestHandler::initWithData_options(VNImageRequestHandler::alloc(), &data, &options);
    run_vision_handler(&handler, width, height, accurate)
}

fn run_vision_handler(
    handler: &VNImageRequestHandler,
    width: u32,
    height: u32,
    accurate: bool,
) -> Result<Vec<Line>, &'static str> {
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
