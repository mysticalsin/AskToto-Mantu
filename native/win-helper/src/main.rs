//! metis-win-helper: the small, read-only questions Métis asks Windows, one process per job, in place of a lasting
//! PowerShell. It installs no hook, injects no input, writes no file and never touches the network.

// No console host next to each process. Not for tests: their harness needs its console.
#![cfg_attr(not(test), windows_subsystem = "windows")]

#[cfg(any(windows, metis_typecheck))]
mod jobs;
#[cfg(any(windows, metis_typecheck, test))]
mod pure;
#[cfg(any(windows, metis_typecheck))]
mod win;

#[cfg(any(windows, metis_typecheck))]
fn main() {
    // First, for every command: see the function.
    win::end_startup_feedback();
    // args_os: args() would panic on a word that is not valid Unicode, and that is only a bad argument.
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let words: Option<Vec<&str>> = args.iter().map(|word| word.to_str()).collect();
    std::process::exit(jobs::run(words.as_deref().unwrap_or_default()));
}

#[cfg(not(any(windows, metis_typecheck)))]
fn main() {
    eprintln!("metis-win-helper: Windows only");
    std::process::exit(3);
}
