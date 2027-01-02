//! The five jobs: what is asked of Windows (win.rs) and how the answer is written (pure.rs).

use std::io::{Read, Write};
use std::time::Duration;

use crate::pure::{self, Command};
use crate::win;

/// Done, or the parent is gone, or nobody reads any more.
const EXIT_OK: i32 = 0;
/// Unknown command or bad argument.
const EXIT_USAGE: i32 = 2;
/// The job cannot be done here: Métis asks PowerShell instead.
const EXIT_CANNOT: i32 = 3;

const FRONTMOST_INTERVAL_MS: u32 = 800;
/// One look of the window watcher, so both watchers see that their parent is gone within about a second.
const PARENT_CHECK_MS: u32 = 800;

pub fn run(args: &[&str]) -> i32 {
    match pure::parse_command(args) {
        None => EXIT_USAGE,
        Some(Command::WatchFrontmost { parent }) => watch_frontmost(parent),
        Some(Command::WatchModifiers {
            interval_ms,
            parent,
        }) => watch_modifiers(interval_ms, parent),
        Some(Command::StatAttributes) => stat_attributes(),
        Some(Command::ProcessLinks) => process_links(),
        Some(Command::Battery) => battery(),
    }
}

/// False when nobody reads any more. Not print!, which panics on a closed pipe.
fn emit(text: &str) -> bool {
    let mut out = std::io::stdout().lock();
    out.write_all(text.as_bytes())
        .and_then(|()| out.flush())
        .is_ok()
}

/// Looks, prints what `look` returns, sleeps, until the parent is gone or the pipe is closed.
fn watch(parent_pid: u32, interval_ms: u32, mut look: impl FnMut() -> Option<String>) -> i32 {
    let Some(parent) = win::open_parent(parent_pid) else {
        return EXIT_OK;
    };
    let mut since_check = 0;
    loop {
        if let Some(line) = look() {
            if !emit(&line) {
                return EXIT_OK;
            }
        }
        std::thread::sleep(Duration::from_millis(interval_ms.into()));
        since_check += interval_ms;
        if since_check >= PARENT_CHECK_MS {
            since_check = 0;
            if parent.gone() {
                return EXIT_OK;
            }
        }
    }
}

fn watch_frontmost(parent_pid: u32) -> i32 {
    let mut seen = pure::FrontmostWatch::default();
    watch(parent_pid, FRONTMOST_INTERVAL_MS, || {
        let (hwnd, pid) = win::foreground_window();
        seen.changed(hwnd, pid)
            .then(|| pure::frontmost_line(hwnd, pid, &win::window_title(hwnd)))
    })
}

fn watch_modifiers(interval_ms: u32, parent_pid: u32) -> i32 {
    let mut keys = pure::ModifierWatch::with_interval(interval_ms);
    watch(parent_pid, interval_ms, || keys.look(win::key_state))
}

fn stat_attributes() -> i32 {
    // Before any question: without it Windows hides the cloud marks from this program and a cloud-only file would
    // look like one on this device.
    if !win::expose_placeholders() {
        return EXIT_CANNOT;
    }
    let mut input = Vec::new();
    if std::io::stdin().read_to_end(&mut input).is_err() {
        return EXIT_CANNOT;
    }
    emit(&pure::stat_answer(&input, win::file_attributes));
    EXIT_OK
}

fn process_links() -> i32 {
    let Some(links) = win::process_links() else {
        return EXIT_CANNOT;
    };
    emit(&pure::link_lines(&links));
    EXIT_OK
}

fn battery() -> i32 {
    let Some((flag, percent)) = win::battery_status() else {
        return EXIT_CANNOT;
    };
    if let Some(line) = pure::battery_line(flag, percent) {
        emit(&line);
    }
    EXIT_OK
}
