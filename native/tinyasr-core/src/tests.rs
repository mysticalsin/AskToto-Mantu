//! What can be tested without a model file. Decoding with the real files is proved where they can be downloaded.

use crate::core::*;

/// Repeatable noise (xorshift), so a failure can be run again.
fn noise(len: usize, mut seed: u64) -> Vec<u8> {
    (0..len)
        .map(|_| {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed as u8
        })
        .collect()
}

fn damaged_files() -> Vec<Vec<u8>> {
    let mut files = vec![Vec::new(), b"TZF7".to_vec(), b"TLID".to_vec(), vec![0; 4096], noise(1, 1), noise(65_536, 2)];
    // a right beginning followed by noise, so settings and counts are cut off or make no sense
    for magic in [&b"TZF7"[..], &b"TLID\x01\x00\x00\x00"[..], &b"\x08\x08\x3a"[..]] {
        for seed in 1..40 {
            let mut file = magic.to_vec();
            file.extend(noise(seed as usize * 37, seed));
            files.push(file);
        }
    }
    files
}

#[test]
fn damaged_empty_and_random_model_files_are_errors() {
    for file in damaged_files() {
        assert!(load_models(&file, &file, 2).is_err(), "pack of {} bytes", file.len());
        assert!(load_detector(&file, &file, 2).is_err(), "detector of {} bytes", file.len());
    }
}

#[test]
fn a_panic_is_an_error_and_the_next_call_works() {
    let failed: Result<(), String> = guarded(|| panic!("boom"));
    assert_eq!(failed.unwrap_err(), "the speech library failed");
    assert_eq!(guarded(|| Ok(1)), Ok(1));
}

#[test]
fn audio_that_is_empty_too_long_or_not_finite_is_refused() {
    assert!(check_audio(&[]).is_err());
    assert!(check_audio(&vec![0.0; MAX_SAMPLES]).is_ok());
    assert!(check_audio(&vec![0.0; MAX_SAMPLES + 1]).is_err());
    for bad in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
        assert!(check_audio(&[0.0, bad]).is_err());
    }
}

#[test]
fn a_model_can_be_disposed_twice_and_while_it_is_in_use() {
    let mut held = Held::new(vec![1_u8, 2, 3]);
    let in_use = held.get().unwrap();
    let watch = std::sync::Arc::downgrade(&in_use);
    let worker = std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(20));
        in_use.len()
    });
    held.dispose();
    held.dispose();
    assert_eq!(held.get().unwrap_err(), "the model was disposed");
    assert_eq!(worker.join().unwrap(), 3);
    assert!(watch.upgrade().is_none(), "freed when the last user ends");
}
