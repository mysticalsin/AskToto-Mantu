// Throwaway: the same work in Rust, each file looked at once and the small ones read, with n threads.
use std::{env, fs, path::PathBuf, thread, time::Instant};
fn main() {
    let args: Vec<String> = env::args().collect();
    let root = PathBuf::from(&args[1]);
    let n: usize = args[2].parse().unwrap();
    let list = |dir: PathBuf, ext: &str| -> Vec<PathBuf> {
        fs::read_dir(dir).unwrap().map(|e| e.unwrap().path()).filter(|p| p.extension().map_or(false, |x| x == ext)).collect()
    };
    let mut times = Vec::new();
    let mut bytes = 0usize;
    for _ in 0..5 {
        let from = Instant::now();
        let md = list(root.clone(), "md");
        let json = list(root.join(".brain").join("meetings"), "json");
        let mut handles = Vec::new();
        for k in 0..n {
            let mine: Vec<(PathBuf, bool)> = md.iter().map(|p| (p.clone(), false)).chain(json.iter().map(|p| (p.clone(), true)))
                .enumerate().filter(|(i, _)| i % n == k).map(|(_, x)| x).collect();
            handles.push(thread::spawn(move || {
                let mut total = 0usize;
                for (p, read) in mine {
                    let m = fs::symlink_metadata(&p).unwrap();
                    if m.file_type().is_symlink() { continue; }
                    if read { total += fs::read(&p).unwrap().len(); }
                }
                total
            }));
        }
        bytes = handles.into_iter().map(|h| h.join().unwrap()).sum();
        times.push(from.elapsed().as_millis());
    }
    times.sort();
    println!("Rust, {} threads, one look each: {} ms ({} bytes)", n, times[2], bytes);
}
